/// <reference types="@vitest/browser-playwright/context" />

import { afterEach, describe, expect, onTestFinished, test, vi } from "vitest";

import { page, userEvent } from "vitest/browser";

import { createElement, useReducer, useState } from "react";

// Load Mantine's stylesheet so components render with their real
// geometry: without it the Stepper's completed-step icon has no size
// bound and blankets the top bar, intercepting unrelated clicks.
import "@mantine/core/styles.css";

import {
  CONSENT_FACTS,
  describeDeduplicatePair,
} from "@alcove/consent/consentFacts";
import {
  NEXT_SECRET_STORE_FAILED_ABORT_REASON,
  PARTNER_CERTIFICATE_ABSENT_ABORT_REASON,
  PARTNER_CERTIFICATE_DIVERGENT_ABORT_REASON,
  PSI_SET_REFUSED_ABORT_REASON,
  PSI_SET_TOO_LARGE_ABORT_REASON,
} from "@alcove/connection/partnerAbortFrame";
import {
  PartnerProtocolRefusalError,
  PeerAbortError,
  RoundSetLimitError,
  markStatesItsOwnNextStep,
} from "@alcove/errors/errors";
import { LEGAL_AGREEMENT_LABELS } from "@alcove/consent/termsSettingLabels";
import { NO_MATCH_ADVICE } from "@alcove/exchange/noMatchAdvice";
import { describeResolvedMatching } from "@alcove/exchange/pairTableProjection";
import { encodeInvitation } from "@alcove/exchange-file/invitation";
import { generateSharedSecret } from "@alcove/connection-settings/connection";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";
import { minimalPreparedExchange } from "@alcove/exchange/testing/minimalExchange";
import { sanitizeForDisplay } from "@alcove/untrusted-text/sanitizeForDisplay";

import {
  ACCEPTOR_SCREEN_INITIAL,
  acceptorScreenReducer,
} from "@exchange/acceptorScreenModel";
import {
  acceptorColumnsEditorState,
  acceptorInitialColumnsState,
  acceptorVerdict,
} from "@exchange/acceptorColumnsModel";
import { ACCEPTED_INVITATION_STORAGE_KEY } from "@exchange/acceptedInvitation";
import { ACCEPTOR_NAME_CONTROL_CHAR_PROBLEM } from "@exchange/acceptorModel";
import { WebAcceptorScreen } from "@web/WebAcceptorScreen";

import { AFTER_OTHER_LINES_MS } from "@components/useDeferredAnnouncement";
import { AcceptorColumnsStep } from "@exchange/AcceptorColumnsStep";
import { STEP_STATE_KEY } from "@exchange/stepHistory";

import {
  ACCEPTED_INVITATION_ALLOWED_RELAYS_SCOPE,
  ALLOWED_RELAYS_FIELD_DESCRIPTION,
  ALLOWED_RELAYS_UNSET_SUMMARY,
  EXCHANGE_ALLOWED_RELAYS_SCOPE,
  KEPT_BY_ALLOWED_RELAYS,
  LEFT_OUT_BY_ALLOWED_RELAYS,
  allowedRelaysSummary,
} from "@psi/transport/relayRestriction";
import {
  NO_DRIVABLE_ENDPOINT_REFUSAL,
  SHARED_FOLDER_INVITATION_REFUSAL,
} from "@psi/acceptInvitation";
import {
  PARTNER_REFUSED_SET_TITLE,
  PARTNER_SECRET_NOT_SAVED_TITLE,
  PARTNER_SET_TOO_LARGE_TITLE,
} from "@psi/managed/managedFailureCopy";
import { INVITATION_TEXT_REFUSAL_TEXT } from "@psi/invitationToken";
import { NonEmptyRateController } from "@psi/workers/nonEmptyAggregateController";
import { PartnerSecretNotSavedError } from "@psi/partnerSecretNotSaved";
import { WebLobby } from "@web/WebLobby";
import { dialAsAcceptor } from "@psi/transport/rendezvous";
import { stagesFor } from "@exchange/exchangeRun";
import styles from "@styles/app.module.css";

// Assertions below derive their expected string from this function, so they pin
// that a string sink has the same form the panel does, not what that form is;
// the literal FSI/PDI/marker expectations live in
// apps/web/test/unit/components/columnNameDisplay.test.ts, which is critical for all of
// them.
import { CSV_DELIMITER_OTHER } from "@components/csvDelimiterChoice";
import { isolatedColumnName } from "@components/ColumnName";

import { MetadataGrid } from "@components/MetadataGrid";

import { applyDisclosure, setColumnType } from "@psi/metadataEditing";
import { demotionNotice } from "@psi/inviterEditor";

import { acceptorTerms, encodeAcceptToken } from "./acceptFixtures";
import { createAppMount, flushPendingUpdates } from "./renderApp";
import { removeOwnRelay, setOwnRelay } from "./connectionSettings";
import { expandFieldCards } from "./fieldCards";
import { expectConsole } from "./expectedConsole";
import { listenForStatus } from "./spokenStatus";
import { openDisclosure } from "./collapsePanels";
import { visualOrderWithin } from "./visualOrder";

import {
  TEST_RUN_COMPLETION,
  lifecycleCall,
  lifecycleCalls,
  parkedRelays,
} from "./moduleMocks";

import type { AcceptorColumnsState } from "@exchange/acceptorColumnsModel";
import type { AcceptorScreenState } from "@exchange/acceptorScreenModel";
import type { ComponentProps } from "react";
import type { InvitationToken } from "@alcove/exchange-file/invitation";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";
import type { Metadata } from "@alcove/linkage-terms/metadata";
import type { PreparedExchange } from "@alcove/exchange/exchange";

// Capture what the router boundary was navigated to, so the lobby paste test
// can assert the target and hash.
const navigation = vi.hoisted(() => ({
  calls: [] as Array<unknown>,
}));
vi.mock("@tanstack/react-router", async () =>
  (await import("./moduleMocks")).reactRouterMock({
    onNavigate: (options) => navigation.calls.push(options),
    resolveLinks: true,
  }),
);

// Hold the invitation decode for one test, so the pending phase -- which the
// screen otherwise leaves within a commit or two of mount -- is observable. With
// the flag unset it delegates to the real preparation.
const decodeHarness = vi.hoisted(() => ({ hold: false }));
vi.mock("@psi/acceptInvitation", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    prepareAcceptedInvitation: (...args: Array<unknown>) =>
      decodeHarness.hold
        ? new Promise(() => undefined)
        : (
            actual.prepareAcceptedInvitation as (
              ...a: Array<unknown>
            ) => Promise<unknown>
          )(...args),
  };
});

// Defer or fail the CSV parse per-test to observe the parse-behind-consent gate
// (the loader is untouched until "Accept and continue" fires with consent) and
// the read-failure path, which a real parse of an inline File cannot reach
// deterministically. With both settings unset it delegates to the real loader.
const csvLoadHarness = vi.hoisted(() => ({
  defer: false,
  fail: undefined as Error | undefined,
  called: 0,
  lastSignal: undefined as AbortSignal | undefined,
  /** The file and separator of the last read. */
  lastRead: undefined as { name: string; delimiter?: string } | undefined,
  resolve: undefined as ((value: unknown) => void) | undefined,
}));
vi.mock("@psi/workers/csvParseController", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    loadCSVFileOffMainThread: (
      file: File,
      options?: { signal?: AbortSignal; delimiter?: string },
    ) => {
      csvLoadHarness.lastRead = {
        name: file.name,
        ...(options?.delimiter !== undefined && {
          delimiter: options.delimiter,
        }),
      };
      csvLoadHarness.called += 1;
      csvLoadHarness.lastSignal = options?.signal;
      if (csvLoadHarness.fail !== undefined)
        return Promise.reject(csvLoadHarness.fail);
      if (!csvLoadHarness.defer)
        return (
          actual.loadCSVFileOffMainThread as (
            f: unknown,
            o?: unknown,
          ) => Promise<unknown>
        )(file, options);
      return new Promise((resolve) => {
        csvLoadHarness.resolve = resolve;
      });
    },
  };
});

// The rendezvous dial runs only inside the run lifecycle's acquire closure,
// which the lifecycle stub below never invokes.
vi.mock("@psi/transport/rendezvous", async () =>
  (await import("./moduleMocks")).rendezvousMock(),
);

vi.mock("@psi/transport/websocketRelayConnection", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  parkWebSocketRelayConnection: vi.fn(
    (await import("./moduleMocks")).unpairedRelay,
  ),
}));

// Stub the run lifecycle so launching an exchange never dials: record each
// invocation's options so a test can drive the captured onStages/onStage/
// onResult/onError callbacks -- the same callbacks the real lifecycle fires --
// and assert the acceptor's run/completion screens against them (the
// exchange.test.ts pattern).
vi.mock("@psi/exchangeLifecycle", async (importOriginal) =>
  (await import("./moduleMocks")).exchangeLifecycleMock(importOriginal),
);

// The launch the run hook last received, so a test can read the delimiter the
// run writes its result with and the relays it may use. The real hook still
// runs.
interface CapturedLaunch {
  csvDelimiter?: string;
  allowedRelays?: ReadonlyArray<string>;
  edits?: { metadata: Metadata };
}
const launchHarness = vi.hoisted(() => ({
  last: undefined as CapturedLaunch | undefined,
}));
vi.mock("@web/useWebAcceptorExchange", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const useWebAcceptorExchange = actual.useWebAcceptorExchange as (args: {
    launch: CapturedLaunch | undefined;
  }) => unknown;
  return {
    ...actual,
    useWebAcceptorExchange: (args: { launch: CapturedLaunch | undefined }) => {
      if (args.launch !== undefined) launchHarness.last = args.launch;
      return useWebAcceptorExchange(args);
    },
  };
});

// stagesFor reads only the linkage terms off the prepared exchange, so a
// terms-only stand-in exercises the real acceptor stage-tree derivation.
function preparedWith(
  linkageStrategy: "cascade" | "single-pass",
  keyCount: number,
): PreparedExchange {
  return minimalPreparedExchange({
    linkageTerms: {
      ...getDefaultLinkageTerms("Accept-screen fixture"),
      linkageStrategy,
      linkageKeys: Array.from({ length: keyCount }, (_, i) => ({
        name: `key ${i + 1}`,
        elements: [],
      })),
    },
  });
}

// A key whose first name matches its single-character deletions: a candidate
// set with no split.
const FUZZY_NAME_KEY: LinkageTerms["linkageKeys"][number] = {
  name: "name",
  elements: [
    { field: "firstName", generateFuzzyComparisons: "edit_distances" },
    { field: "lastName" },
  ],
};

// A token holding a future expiry and a declared payload send (the columns the
// inviter will send the acceptor, so the settled ledger's received row names
// them), for the run tests that assert the captured `expires`, the settled
// ledger, and jumping past the deadline to swap Try again for start-over.
async function encodeRunToken(): Promise<string> {
  const token: InvitationToken = {
    version: "1",
    linkageTerms: {
      ...acceptorTerms,
      payload: {
        send: [{ name: "enrollment_date" }, { name: "program_code" }],
      },
    },
    sharedSecret: generateSharedSecret(),
    expires: new Date(Date.now() + 3600 * 1000).toISOString(),
    connectionEndpoint: {
      channel: "webrtc",
      host: "127.0.0.1",
      port: 3000,
      path: "/api/",
    },
  };
  return encodeInvitation(token);
}

// Encode a token WITHOUT schema/expiry validation, mirroring encodeInvitation's
// wire format (base64url body plus a 4-byte SHA-256 checksum), so a test can mint
// a checksum-valid string that is already expired -- encodeInvitation itself
// rejects a past `expires`, so it cannot produce one (the acceptConsentGate
// pattern).
async function encodeRaw(obj: unknown): Promise<string> {
  const toBase64Url = (b: Uint8Array): string =>
    btoa(Array.from(b, (x) => String.fromCharCode(x)).join(""))
      .replace(/\+/g, "-")
      .replace(/\//g, "_")
      .replace(/=/g, "");
  const bytes = new TextEncoder().encode(JSON.stringify(obj));
  const body = toBase64Url(bytes);
  const hashBuf = await globalThis.crypto.subtle.digest("SHA-256", bytes);
  return body + toBase64Url(new Uint8Array(hashBuf).slice(0, 4));
}

async function encodeExpiredToken(): Promise<string> {
  return encodeRaw({
    version: "1",
    linkageTerms: acceptorTerms,
    sharedSecret: generateSharedSecret(),
    expires: "2000-01-01T00:00:00.000Z",
    connectionEndpoint: {
      channel: "webrtc",
      host: "127.0.0.1",
      port: 3000,
      path: "/api/",
    },
  });
}

function csvFile(content: string): File {
  return new File([content], "cohort_intake.csv", { type: "text/csv" });
}

const app = createAppMount();

afterEach(() => {
  // Safety check for the fake-Date test below: a failure between useFakeTimers
  // and its finally must not leak a frozen clock into the rest of the suite.
  vi.useRealTimers();
  app.unmount();
  navigation.calls.length = 0;
  decodeHarness.hold = false;
  csvLoadHarness.defer = false;
  csvLoadHarness.fail = undefined;
  csvLoadHarness.called = 0;
  csvLoadHarness.lastSignal = undefined;
  csvLoadHarness.lastRead = undefined;
  csvLoadHarness.resolve = undefined;
  lifecycleCalls.length = 0;
  launchHarness.last = undefined;
  window.location.hash = "";
});

// Consent and name -- the full consent action short of choosing a file.
async function consentAndName() {
  await userEvent.click(page.getByRole("checkbox"));
  await userEvent.fill(page.getByLabelText("Your name"), "Sam Alvarez");
}

/** Mark `column` as sent on the columns step, through the grid's own control. */
async function markSent(column: string) {
  await userEvent.selectOptions(
    page.getByRole("combobox", {
      name: `How it is used: ${isolatedColumnName(column)}`,
      exact: true,
    }),
    "Sent to your partner",
  );
}

/** The seed for `columns` with each column that inference does not recognize
 * (the seed lists it as ignored) marked to send. */
function seededWithUnrecognizedSent(
  columns: Array<string>,
): AcceptorColumnsState {
  const seeded = acceptorInitialColumnsState(columns);
  return {
    ...seeded,
    metadata: seeded.metadata.map((column) =>
      column.role === "ignored" ? applyDisclosure(column, "payload") : column,
    ),
  };
}

describe("lobby: review invitation", () => {
  test("a pasted token navigates to the acceptor screen with the token in the hash", async () => {
    app.render(createElement(WebLobby));
    await expect.element(page.getByLabelText("Invitation")).toBeInTheDocument();

    // A deep-link URL: the token is everything after the first '#'.
    await userEvent.fill(
      page.getByLabelText("Invitation"),
      "https://example.test/accept#ABC123",
    );
    await userEvent.click(
      page.getByRole("button", { name: "Review invitation" }),
    );

    expect(navigation.calls).toEqual([{ to: "/accept", hash: "ABC123" }]);
  });

  test("the invitation field takes focus when the page opens at its fragment", async () => {
    window.location.hash = "accept-invitation";
    try {
      app.render(createElement(WebLobby));
      await vi.waitFor(() => {
        expect(document.activeElement).toBe(
          page.getByLabelText("Invitation").element(),
        );
      });
    } finally {
      window.location.hash = "";
    }
  });

  test("Review invitation stays enabled and names the missing invitation when the field holds no usable token", async () => {
    app.render(createElement(WebLobby));
    const review = page.getByRole("button", { name: "Review invitation" });
    const required = page.getByText("An invitation is required");
    // Empty field: the action is offered, and clicking it says what is missing.
    await expect.element(review).toBeEnabled();
    await userEvent.click(review);
    await expect.element(required).toBeInTheDocument();

    // Typing clears the error.
    await userEvent.fill(page.getByLabelText("Invitation"), "   ");
    expect(required.query()).toBeNull();

    // Whitespace alone is not a usable token.
    await userEvent.click(review);
    await expect.element(required).toBeInTheDocument();

    // A URL whose fragment is empty is a cut-off link.
    await userEvent.fill(
      page.getByLabelText("Invitation"),
      "https://example.test/accept#",
    );
    await userEvent.click(review);
    await expect
      .element(page.getByText(INVITATION_TEXT_REFUSAL_TEXT.cutOffLink))
      .toBeInTheDocument();

    // No navigation happened while the field held no usable token.
    expect(navigation.calls).toEqual([]);
  });
});

describe("acceptor screen: decode gate", () => {
  test("an expired invitation renders the focused cannot-accept alert", async () => {
    window.location.hash = await encodeExpiredToken();
    app.render(createElement(WebAcceptorScreen));

    const alert = page.getByText("Cannot accept this invitation");
    await expect.element(alert).toBeInTheDocument();
    await expect
      .element(page.getByText("This invitation has expired", { exact: false }))
      .toBeInTheDocument();
    // The alert receives focus so a screen-reader user is taken to the failure.
    await vi.waitFor(() => {
      expect(
        (document.activeElement as HTMLElement | null)?.textContent,
      ).toContain("Cannot accept this invitation");
    });
    // No rail or ledger on a failed decode -- nothing to review.
    expect(document.querySelector("nav")).toBeNull();
    expect(document.querySelector("aside")).toBeNull();
  });

  test("a shared-folder invitation says where to accept it, and links the guides", async () => {
    window.location.hash = await encodeRaw({
      version: "1",
      linkageTerms: acceptorTerms,
      sharedSecret: generateSharedSecret(),
      connectionEndpoint: { channel: "filedrop", path: "/srv/exchange" },
    });
    app.render(createElement(WebAcceptorScreen));

    await expect
      .element(
        page.getByText(SHARED_FOLDER_INVITATION_REFUSAL, { exact: false }),
      )
      .toBeVisible();
    await expect
      .element(
        page.getByRole("link", {
          name: "See the guides to the console and the command line",
        }),
      )
      .toHaveAttribute("href", "https://alcoveproject.org/instructions");
  });

  test("an invitation that names no server or folder keeps its own message", async () => {
    window.location.hash = await encodeRaw({
      version: "1",
      linkageTerms: acceptorTerms,
      sharedSecret: generateSharedSecret(),
    });
    app.render(createElement(WebAcceptorScreen));

    await expect
      .element(page.getByText(NO_DRIVABLE_ENDPOINT_REFUSAL, { exact: false }))
      .toBeVisible();
    expect(app.container.textContent).not.toContain("shared-folder");
  });

  test("the pending line has no live role, so it announces nothing", async () => {
    decodeHarness.hold = true;
    window.location.hash = await encodeAcceptToken();
    app.render(createElement(WebAcceptorScreen));

    const pending = page.getByText("Reading your invitation...");
    await expect.element(pending).toBeVisible();
    // The decode runs once on mount, so this sentence is initial page content
    // that no later change reaches: a live role on it would assert an
    // announcement nothing performs. The settle takes focus to the terms, the
    // block, or the error alert, which is what the other tests here pin.
    expect(
      pending.element().closest('[aria-live], [role="status"], [role="alert"]'),
    ).toBeNull();
  });

  test("an empty fragment renders the cannot-accept alert", async () => {
    window.location.hash = "";
    app.render(createElement(WebAcceptorScreen));
    await expect
      .element(page.getByText("Cannot accept this invitation"))
      .toBeInTheDocument();
    await expect
      .element(page.getByText("No invitation was found", { exact: false }))
      .toBeInTheDocument();
  });

  test("an empty fragment links to the start page's invitation field", async () => {
    window.location.hash = "";
    app.render(createElement(WebAcceptorScreen));
    const link = page.getByRole("link", {
      name: "Paste the invitation on the start page",
    });
    await expect.element(link).toBeInTheDocument();
    expect(link.element().getAttribute("href")).toBe(
      "/quick#accept-invitation",
    );
  });

  test("a link changed in transit gets one plain remedy, the detail behind a disclosure", async () => {
    const encoded = await encodeAcceptToken();
    const last = encoded.slice(-1);
    window.location.hash = encoded.slice(0, -1) + (last === "A" ? "B" : "A");
    app.render(createElement(WebAcceptorScreen));
    await expect
      .element(
        page.getByText("This link looks incomplete or changed in transit", {
          exact: false,
        }),
      )
      .toBeInTheDocument();
    await expect
      .element(page.getByRole("link", { name: "paste it on the start page" }))
      .toBeInTheDocument();
    const detail = document.querySelector("details");
    expect(detail?.open).toBe(false);
    expect(detail?.textContent).toContain("invitation checksum mismatch");
    // Focus still lands on the alert, so the remedy is read first.
    await vi.waitFor(() => {
      expect(
        (document.activeElement as HTMLElement | null)?.textContent,
      ).toContain("Cannot accept this invitation");
    });
  });

  test("a ready decode moves focus to the terms heading", async () => {
    window.location.hash = await encodeAcceptToken();
    app.render(createElement(WebAcceptorScreen));
    const heading = page.getByText("Invitation from County Health Department");
    await expect.element(heading).toBeInTheDocument();
    // headingRef + tabIndex=-1 on InvitationTerms's own heading, so a
    // keyboard/screen-reader user lands on the revealed terms rather than the
    // spinner that preceded them.
    await vi.waitFor(() => {
      expect(document.activeElement).toBe(heading.element());
    });
  });

  test("a schema-failure decode renders the collapsed one-line error", async () => {
    // A checksum-valid token that fails the invitation schema (an invalid
    // sharedSecret) makes decodeInvitation throw a ZodError. The acceptor must
    // see the collapsed `<path>: <message>` one-liner from describeDecodeError,
    // never Zod's serialized issues blob.
    window.location.hash = await encodeRaw({
      version: "1",
      linkageTerms: acceptorTerms,
      sharedSecret: "not-a-valid-shared-secret",
      connectionEndpoint: {
        channel: "webrtc",
        host: "127.0.0.1",
        port: 3000,
        path: "/api/",
      },
    });
    app.render(createElement(WebAcceptorScreen));

    await expect
      .element(page.getByText("Cannot accept this invitation"))
      .toBeInTheDocument();
    const text = document.body.textContent;
    expect(text).toContain("sharedSecret:");
    // The raw blob is `JSON.stringify(issues)`, which always has a "code"
    // key; the readable one-liner never does.
    expect(text).not.toContain('"code"');
  });

  test("a rejected endpoint key renders escaped once in the decode alert", async () => {
    // This alert is a React text node, which neutralizes HTML markup but not a
    // bidi override, so the description reaching it is escaped where it is
    // composed -- and escaped ONCE: the key holds a literal backslash, which a
    // second pass would quadruple on the surface naming the field to remove.
    const hostileKey = "col\u202e\\x";
    window.location.hash = await encodeRaw({
      version: "1",
      linkageTerms: acceptorTerms,
      sharedSecret: generateSharedSecret(),
      connectionEndpoint: {
        channel: "webrtc",
        host: "127.0.0.1",
        port: 3000,
        path: "/api/",
        [hostileKey]: "x",
      },
    });
    app.render(createElement(WebAcceptorScreen));

    await expect
      .element(page.getByText("Cannot accept this invitation"))
      .toBeInTheDocument();
    const text = document.body.textContent;
    expect(text).toContain(
      `Remove unexpected field(s): ${sanitizeForDisplay(hostileKey)}`,
    );
    expect(text).not.toContain("\u202e");
  });

  // The name class the CSV header read removes is refused where a partner's
  // token is decoded, and this seat is where a browser acceptor meets that
  // refusal. Each case plants an ASCII marker beside the character, so a name
  // that reached the notice shows as printable text rather than an invisible
  // byte, and asserts the rendered notice is plain ASCII: neither the marker
  // nor the character itself survives.
  const MARKER = "MARKERWORD";

  test("a sent payload column holding the name class renders no partner byte", async () => {
    window.location.hash = await encodeRaw({
      version: "1",
      linkageTerms: {
        ...acceptorTerms,
        payload: { send: [{ name: `risk\u202e${MARKER}` }] },
      },
      sharedSecret: generateSharedSecret(),
      connectionEndpoint: {
        channel: "webrtc",
        host: "127.0.0.1",
        port: 3000,
        path: "/api/",
      },
    });
    app.render(createElement(WebAcceptorScreen));

    await expect
      .element(page.getByText("Cannot accept this invitation"))
      .toBeInTheDocument();
    const text = document.body.textContent;
    expect(text).toContain("payload.send.0.name:");
    expect(text).not.toContain(MARKER);
    expect(text).toMatch(/^[\x20-\x7e\n]*$/);
  });

  test("a linkage field name holding the name class renders no partner byte", async () => {
    const hostileName = `first\u001b${MARKER}`;
    window.location.hash = await encodeRaw({
      version: "1",
      linkageTerms: {
        ...acceptorTerms,
        linkageFields: [
          { name: hostileName, type: "first_name" },
          { name: "lastName", type: "last_name" },
        ],
        linkageKeys: [
          { name: "first", elements: [{ field: hostileName }] },
          { name: "last", elements: [{ field: "lastName" }] },
        ],
      },
      sharedSecret: generateSharedSecret(),
      connectionEndpoint: {
        channel: "webrtc",
        host: "127.0.0.1",
        port: 3000,
        path: "/api/",
      },
    });
    app.render(createElement(WebAcceptorScreen));

    await expect
      .element(page.getByText("Cannot accept this invitation"))
      .toBeInTheDocument();
    const text = document.body.textContent;
    expect(text).toContain("linkageFields.0.name:");
    expect(text).not.toContain(MARKER);
    expect(text).toMatch(/^[\x20-\x7e\n]*$/);
  });
});

describe("acceptor screen: review terms", () => {
  test("renders the full expanded terms with the unverified-name note and no condensation toggle", async () => {
    window.location.hash = await encodeAcceptToken();
    app.render(createElement(WebAcceptorScreen));

    // The terms heading names the partner and takes focus on ready.
    await expect
      .element(page.getByText("Invitation from County Health Department"))
      .toBeInTheDocument();
    // The review-only unverified-identity note travels with the terms.
    await expect
      .element(page.getByText("Alcove has not verified it", { exact: false }))
      .toBeInTheDocument();

    // Every tier is always-visible at the consent decision point, unaided.
    await expect
      .element(page.getByRole("heading", { name: "How records are matched" }))
      .toBeInTheDocument();

    // The ledger mirrors the proposal with the proposer tag and the trust line.
    await expect
      .element(page.getByText("Proposed by County Health Department"))
      .toBeInTheDocument();
    const ledger = document.querySelector('aside[aria-label="This exchange"]');
    expect(ledger?.textContent).toContain(
      "The fields you match on are encrypted before they leave your machine.",
    );

    // The top bar walks the acceptor spine with Review the terms current;
    // the step indicators share the button's text, so read the label node.
    const rail = document.querySelector(
      'nav[aria-label="Accept an invitation"]',
    );
    expect(rail).not.toBeNull();
    expect(
      (rail as Element).querySelector(
        '[aria-current="step"] .mantine-Stepper-stepLabel',
      )?.textContent,
    ).toBe("Review the terms");
  });

  test("Continue advances to the consent step", async () => {
    window.location.hash = await encodeAcceptToken();
    app.render(createElement(WebAcceptorScreen));
    await expect
      .element(page.getByText("Invitation from County Health Department"))
      .toBeInTheDocument();

    await userEvent.click(
      page.getByRole("button", { name: "Continue: consent & your file" }),
    );
    await expect
      .element(page.getByRole("heading", { level: 1 }))
      .toMatchTextContent("Consent & your file");
  });
});

describe("acceptor screen: consent gate and parse-behind-consent", () => {
  async function reachConsent() {
    window.location.hash = await encodeAcceptToken();
    app.render(createElement(WebAcceptorScreen));
    await expect
      .element(page.getByText("Invitation from County Health Department"))
      .toBeInTheDocument();
    await userEvent.click(
      page.getByRole("button", { name: "Continue: consent & your file" }),
    );
    await expect
      .element(page.getByRole("heading", { level: 1 }))
      .toMatchTextContent("Consent & your file");
  }

  test.each(["retired-step", "toString", "constructor", "__proto__"])(
    "a history entry naming %s, which is no step, is ignored",
    async (step) => {
      await reachConsent();
      window.dispatchEvent(
        new PopStateEvent("popstate", { state: { [STEP_STATE_KEY]: step } }),
      );
      await expect
        .element(page.getByRole("heading", { level: 1 }))
        .toMatchTextContent("Consent & your file");
      await expect.element(page.getByRole("checkbox")).toBeInTheDocument();
    },
  );

  test("the submit is disabled until both consent and a name are supplied", async () => {
    await reachConsent();
    const accept = page.getByRole("button", { name: "Accept and continue" });
    await expect.element(accept).toBeDisabled();
    await expect
      .element(accept)
      .toHaveAccessibleDescription(
        "Check the box above to consent before you continue.",
      );

    // Consent alone is not enough.
    await userEvent.click(page.getByRole("checkbox"));
    await expect.element(accept).toBeDisabled();
    await expect
      .element(accept)
      .toHaveAccessibleDescription(
        "Enter your name or agency above to continue.",
      );

    // A name completes the gate.
    await userEvent.fill(page.getByLabelText("Your name"), "Sam Alvarez");
    await expect.element(accept).toBeEnabled();
    expect(accept.element().hasAttribute("aria-describedby")).toBe(false);

    // Clearing consent re-disables it.
    await userEvent.click(page.getByRole("checkbox"));
    await expect.element(accept).toBeDisabled();
  });

  test("a name holding a control character is refused at the field", async () => {
    await reachConsent();
    const accept = page.getByRole("button", { name: "Accept and continue" });
    await userEvent.click(page.getByRole("checkbox"));

    // A name pasted out of a spreadsheet cell, still holding the separator.
    // The run adopts this value as this party's terms identity, which the
    // library refuses outright -- so the fault is named at the field the
    // operator can still fix rather than showing up once the exchange is under
    // way.
    await userEvent.fill(page.getByLabelText("Your name"), "County\tHealth");
    await expect
      .element(page.getByLabelText("Your name"))
      .toHaveAccessibleDescription(
        expect.stringContaining(ACCEPTOR_NAME_CONTROL_CHAR_PROBLEM),
      );
    await expect.element(accept).toBeDisabled();
    await expect
      .element(accept)
      .toHaveAccessibleDescription(ACCEPTOR_NAME_CONTROL_CHAR_PROBLEM);

    // Correcting it clears the refusal and re-opens the gate.
    await userEvent.fill(page.getByLabelText("Your name"), "County Health");
    await expect.element(accept).toBeEnabled();
    expect(app.container.textContent).not.toContain(
      ACCEPTOR_NAME_CONTROL_CHAR_PROBLEM,
    );
  });

  test("the file is not parsed until Accept fires with the gate satisfied", async () => {
    await reachConsent();

    // Choose a file BEFORE consent: the loader is still untouched (selection is
    // not a parse -- parsing stays behind the gate).
    const fileInput = document.querySelector('input[type="file"]');
    await userEvent.upload(
      page.elementLocator(fileInput as HTMLElement),
      csvFile("first_name,last_name\nAlice,Smith\n"),
    );
    await expect
      .element(page.getByText("cohort_intake.csv", { exact: true }))
      .toBeInTheDocument();
    expect(csvLoadHarness.called).toBe(0);

    // Consent + name enable the action; still no parse.
    await consentAndName();
    expect(csvLoadHarness.called).toBe(0);

    // Accept and continue is the first thing that parses, and only then advances.
    await userEvent.click(
      page.getByRole("button", { name: "Accept and continue" }),
    );
    await expect
      .element(page.getByRole("heading", { level: 1 }))
      .toMatchTextContent("Confirm your columns");
    expect(csvLoadHarness.called).toBe(1);
  });

  test("no connection or exchange setup starts before consent commits", async () => {
    const fetchSpy = vi.spyOn(window, "fetch");
    vi.mocked(dialAsAcceptor).mockClear();
    parkedRelays.length = 0;
    const expectNothingSetUp = () => {
      expect(lifecycleCalls).toHaveLength(0);
      expect(vi.mocked(dialAsAcceptor)).not.toHaveBeenCalled();
      expect(parkedRelays).toHaveLength(0);
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(launchHarness.last).toBeUndefined();
    };
    try {
      window.location.hash = await encodeRunToken();
      app.render(createElement(WebAcceptorScreen));
      await expect
        .element(page.getByText("Invitation from County Health Department"))
        .toBeInTheDocument();
      expectNothingSetUp();

      await userEvent.click(
        page.getByRole("button", { name: "Continue: consent & your file" }),
      );
      const fileInput = document.querySelector('input[type="file"]');
      await userEvent.upload(
        page.elementLocator(fileInput as HTMLElement),
        csvFile("first_name,last_name\nAlice,Smith\n"),
      );
      await expect
        .element(page.getByText("cohort_intake.csv", { exact: true }))
        .toBeInTheDocument();
      await consentAndName();
      // Consent given but not yet committed.
      expectNothingSetUp();

      await userEvent.click(
        page.getByRole("button", { name: "Accept and continue" }),
      );
      await expect
        .element(page.getByRole("heading", { name: "Confirm your columns" }))
        .toBeInTheDocument();
      await userEvent.click(
        page.getByRole("button", { name: "Start exchange" }),
      );
      // The same observation sees the run once it does start.
      await vi.waitFor(() => expect(lifecycleCalls).toHaveLength(1));
    } finally {
      fetchSpy.mockRestore();
    }
  });

  test("the filecard shows the file's size, not a row count", async () => {
    await reachConsent();
    const fileInput = document.querySelector('input[type="file"]');
    await userEvent.upload(
      page.elementLocator(fileInput as HTMLElement),
      csvFile("first_name,last_name\nAlice,Smith\nBob,Jones\n"),
    );
    await expect
      .element(page.getByText("cohort_intake.csv", { exact: true }))
      .toBeInTheDocument();
    // The metadata line names a byte size (KB/MB), never a "rows" count -- the
    // file is held unparsed, so no row count exists at this step.
    const fileCard = document.querySelector('[class*="fileCard"]');
    expect(fileCard?.textContent).toMatch(/\d+\s*(KB|MB)/);
    expect(fileCard?.textContent).not.toMatch(/rows/);
  });

  test("the chosen file's first rows show on request, before consent", async () => {
    await reachConsent();
    const fileInput = page.elementLocator(
      document.querySelector('input[type="file"]') as HTMLElement,
    );
    const rows = Array.from({ length: 8 }, (_unused, i) => `Row${i},Smith\n`);
    await userEvent.upload(
      fileInput,
      csvFile(`first_name,last_name\n${rows.join("")}`),
    );
    const firstRows = page.getByRole("button", { name: "Show the first rows" });
    await expect.element(firstRows).toHaveAttribute("aria-expanded", "false");
    await firstRows.click();
    await expect
      .element(page.getByRole("cell", { name: "Row4" }))
      .toBeInTheDocument();
    expect(page.getByRole("cell", { name: /^Row/ }).elements()).toHaveLength(5);

    // Choosing another file shuts it, so the new file's rows are not shown unasked.
    await userEvent.upload(
      fileInput,
      csvFile("first_name,last_name\nCara,Cole\n"),
    );
    await expect.element(firstRows).toHaveAttribute("aria-expanded", "false");
    expect(document.body.textContent).not.toContain("Cara");
  });

  test("a press with no file chosen moves the focus to what to do, the second time too", async () => {
    await reachConsent();
    await consentAndName();
    const accept = page.getByRole("button", { name: "Accept and continue" });
    const refusal = page.getByRole("group", { name: "Choose a data file" });
    await accept.click();
    await expect.element(refusal).toHaveFocus();
    const first = refusal.element();
    accept.element().focus();
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => first.isConnected).toBe(false);
    await expect.element(refusal).toHaveFocus();
  });

  test("an unreadable CSV shows the could-not-read alert and preserves every input", async () => {
    await reachConsent();
    await consentAndName();
    const fileInput = document.querySelector('input[type="file"]');
    await userEvent.upload(
      page.elementLocator(fileInput as HTMLElement),
      csvFile("first_name,last_name\nAlice,Smith\n"),
    );
    await expect
      .element(page.getByText("cohort_intake.csv", { exact: true }))
      .toBeInTheDocument();

    // The parse fails; the alert appears and no step transition occurs.
    csvLoadHarness.fail = new Error("torn mid-read");
    await userEvent.click(
      page.getByRole("button", { name: "Accept and continue" }),
    );
    const refusal = page.getByRole("group", {
      name: "Could not read your file",
    });
    await expect.element(refusal).toHaveFocus();
    // The same refusal of a second press, by key, takes the focus again.
    const accept = page.getByRole("button", { name: "Accept and continue" });
    await expect.element(accept).toBeEnabled();
    accept.element().focus();
    await userEvent.keyboard("{Enter}");
    await expect.element(refusal).toHaveFocus();
    expect(
      page.getByRole("heading", { name: "Confirm your columns" }).query(),
    ).toBeNull();

    // The inputs survive the failure: consent still checked, name still filled,
    // the file card still shown.
    expect(
      (page.getByRole("checkbox").element() as HTMLInputElement).checked,
    ).toBe(true);
    expect(
      (page.getByLabelText("Your name").element() as HTMLInputElement).value,
    ).toBe("Sam Alvarez");
    await expect
      .element(page.getByText("cohort_intake.csv", { exact: true }))
      .toBeInTheDocument();
  });
});

describe("acceptor screen: the separator changed while the file is read", () => {
  const separator = () =>
    page.getByRole("combobox", { name: "How your file separates fields" });
  const accept = () =>
    page.getByRole("button", { name: "Accept and continue" });
  const choose = (name: string, content: string) =>
    userEvent.upload(
      page.elementLocator(
        document.querySelector('input[type="file"]') as HTMLElement,
      ),
      new File([content], name, { type: "text/csv" }),
    );
  const atHeading = (heading: string) =>
    expect
      .element(page.getByRole("heading", { level: 1 }))
      .toMatchTextContent(heading);

  async function consentToFile(name: string, content: string) {
    window.location.hash = await encodeAcceptToken();
    app.render(createElement(WebAcceptorScreen));
    await userEvent.click(
      page.getByRole("button", { name: "Continue: consent & your file" }),
    );
    await atHeading("Consent & your file");
    await consentAndName();
    await choose(name, content);
  }
  /** Accepts, with a read that does not end by itself. */
  async function acceptHeldOpen(name: string) {
    csvLoadHarness.defer = true;
    await accept().click();
    await vi.waitFor(() =>
      expect(csvLoadHarness.lastRead).toEqual({ name, delimiter: "," }),
    );
    csvLoadHarness.defer = false;
  }

  test("a first file is read by the separator shown", async () => {
    await consentToFile("a.csv", "first_name;last_name\nAnn;Lee\n");
    await acceptHeldOpen("a.csv");
    const signal = csvLoadHarness.lastSignal;
    expect(separator().element().hasAttribute("disabled")).toBe(false);

    await separator().selectOptions(";");
    expect(signal?.aborted).toBe(true);
    await atHeading("Confirm your columns");
    expect(csvLoadHarness.lastRead).toEqual({ name: "a.csv", delimiter: ";" });
    await expect
      .element(
        page.getByRole("combobox", {
          name: `How it is used: ${isolatedColumnName("last_name")}`,
          exact: true,
        }),
      )
      .toBeInTheDocument();
  });

  test("a file replacing one already read is read, not the earlier one", async () => {
    await consentToFile("a.csv", "first_name,last_name\nAnn,Lee\n");
    await accept().click();
    await atHeading("Confirm your columns");
    window.history.back();
    await atHeading("Consent & your file");
    await choose("b.csv", "first_name;last_name\nCara;Cole\n");
    await acceptHeldOpen("b.csv");

    await separator().selectOptions(";");
    await atHeading("Confirm your columns");
    expect(csvLoadHarness.lastRead).toEqual({ name: "b.csv", delimiter: ";" });
  });

  test("a read by the new separator that fails leaves the focus on the separator", async () => {
    await consentToFile("a.csv", "first_name;last_name\nAnn;Lee\n");
    await acceptHeldOpen("a.csv");
    csvLoadHarness.fail = new Error("torn mid-read");
    (separator().element() as HTMLElement).focus();

    await separator().selectOptions(";");
    await expect
      .element(page.getByRole("group", { name: "Could not read your file" }))
      .toBeInTheDocument();
    await flushPendingUpdates();
    await expect.element(separator()).toHaveFocus();
  });

  test("a read that fails leaves the focus in a field the person moved to", async () => {
    await consentToFile("a.csv", "first_name;last_name\nAnn;Lee\n");
    await acceptHeldOpen("a.csv");
    const name = page.getByLabelText("Your name");
    (name.element() as HTMLElement).focus();

    csvLoadHarness.resolve?.(Promise.reject(new Error("torn mid-read")));
    await expect
      .element(page.getByRole("group", { name: "Could not read your file" }))
      .toBeInTheDocument();
    await flushPendingUpdates();
    await expect.element(name).toHaveFocus();
  });

  test("an empty Other ends the read, and the person accepts once the character is typed", async () => {
    await consentToFile("a.csv", "first_name~last_name\nAnn~Lee\n");
    await acceptHeldOpen("a.csv");
    const signal = csvLoadHarness.lastSignal;

    await separator().selectOptions(CSV_DELIMITER_OTHER);
    expect(signal?.aborted).toBe(true);
    await expect.element(accept()).toBeDisabled();
    expect(document.querySelector(".mantine-LoadingOverlay-root")).toBeNull();

    await userEvent.fill(
      page.getByRole("textbox", { name: "Field separator character" }),
      "~",
    );
    await expect.element(accept()).toBeEnabled();
    await atHeading("Consent & your file");
    await accept().click();
    await atHeading("Confirm your columns");
    expect(csvLoadHarness.lastRead).toEqual({ name: "a.csv", delimiter: "~" });
  });
});

describe("acceptor screen: consent-step legal-agreement display", () => {
  // acceptorTerms has no agreement, so the display tests mint their own
  // agreement-bearing terms; the shared fixture keeps the no-fieldset case.
  const agreementTerms: LinkageTerms = {
    ...acceptorTerms,
    legalAgreement: {
      reference: "MOU-2025-0042",
      purpose: "Program evaluation",
      expirationDate: "2099-12-31",
    },
  };

  async function reachConsentWith(terms: LinkageTerms) {
    window.location.hash = await encodeAcceptToken({ linkageTerms: terms });
    app.render(createElement(WebAcceptorScreen));
    await expect
      .element(page.getByText("Invitation from County Health Department"))
      .toBeInTheDocument();
    await userEvent.click(
      page.getByRole("button", { name: "Continue: consent & your file" }),
    );
    await expect
      .element(page.getByRole("heading", { level: 1 }))
      .toMatchTextContent("Consent & your file");
  }

  test("an agreement-bearing invitation shows the three values, read-only", async () => {
    await reachConsentWith(agreementTerms);
    const fieldset = document.querySelector("fieldset");
    expect(fieldset).not.toBeNull();
    expect(fieldset?.querySelector("legend")?.textContent).toBe(
      "Legal agreement",
    );
    expect(fieldset?.textContent).toContain(
      "Check these values against your signed agreement",
    );
    expect(fieldset?.textContent).toContain(
      `${LEGAL_AGREEMENT_LABELS.reference}: MOU-2025-0042`,
    );
    // The purpose keeps its provenance marker: partner-attested free text,
    // never presented as alcove-endorsed (the InvitationTerms convention).
    expect(fieldset?.textContent).toContain(
      `${LEGAL_AGREEMENT_LABELS.purpose}: Program evaluation`,
    );
    expect(fieldset?.textContent).toContain(
      `${LEGAL_AGREEMENT_LABELS.expirationDate}: 2099-12-31`,
    );
    // Display only: nothing to type, so the fieldset holds no inputs.
    expect(fieldset?.querySelector("input")).toBeNull();
    // Plain-ASCII values read exactly as authored, so no escaping caveat.
    expect(fieldset?.textContent).not.toContain("shown as escape codes");

    // And it adds no precondition: consent plus a name still completes the gate.
    await consentAndName();
    await expect
      .element(page.getByRole("button", { name: "Accept and continue" }))
      .toBeEnabled();
  });

  test("a non-ASCII agreement value renders escaped, with the caveat line", async () => {
    // An accented purpose is legitimate authored text, but sanitizeForDisplay
    // escapes every non-ASCII code point -- the display cannot visually match
    // the signed document, so the caveat line must accompany the escaped form.
    await reachConsentWith({
      ...agreementTerms,
      legalAgreement: {
        reference: "MOU-2025-0042",
        purpose: "Evaluaci\u00f3n del programa",
        expirationDate: "2099-12-31",
      },
    });
    const fieldset = document.querySelector("fieldset");
    expect(fieldset).not.toBeNull();
    // The escaped form displays; the raw accented character never renders.
    expect(fieldset?.textContent).toContain("Evaluaci\\xf3n del programa");
    expect(fieldset?.textContent).not.toContain("\u00f3");
    expect(fieldset?.textContent).toContain(
      "shown as escape codes because they fall outside plain ASCII",
    );
  });

  test("an agreement stating no purpose or expiry says so on each line", async () => {
    await reachConsentWith({
      ...agreementTerms,
      legalAgreement: { reference: "MOU-2025-0042" },
    });
    const fieldset = document.querySelector("fieldset");
    expect(fieldset).not.toBeNull();
    expect(fieldset?.textContent).toContain(
      `${LEGAL_AGREEMENT_LABELS.purpose}: Not stated`,
    );
    expect(fieldset?.textContent).toContain(
      `${LEGAL_AGREEMENT_LABELS.expirationDate}: Not stated`,
    );
    expect(fieldset?.textContent).not.toContain("undefined");
    expect(fieldset?.textContent).not.toContain("shown as escape codes");
  });

  test("an agreement-less invitation shows no legal-agreement fieldset", async () => {
    await reachConsentWith(acceptorTerms);
    expect(document.querySelector("fieldset")).toBeNull();
  });
});

describe("acceptor screen: confirm your columns (verdict, mapper, launch)", () => {
  // Consent, name, choose a file, and press Accept to land on the columns step.
  async function reachColumns(content: string) {
    window.location.hash = await encodeAcceptToken();
    app.render(createElement(WebAcceptorScreen));
    await expect
      .element(page.getByText("Invitation from County Health Department"))
      .toBeInTheDocument();
    await userEvent.click(
      page.getByRole("button", { name: "Continue: consent & your file" }),
    );
    await expect
      .element(page.getByRole("heading", { level: 1 }))
      .toMatchTextContent("Consent & your file");
    await consentAndName();
    const fileInput = document.querySelector('input[type="file"]');
    await userEvent.upload(
      page.elementLocator(fileInput as HTMLElement),
      csvFile(content),
    );
    await expect
      .element(page.getByText("cohort_intake.csv", { exact: true }))
      .toBeInTheDocument();
    await userEvent.click(
      page.getByRole("button", { name: "Accept and continue" }),
    );
    await expect
      .element(page.getByRole("heading", { name: "Confirm your columns" }))
      .toBeInTheDocument();
  }

  test("a blocked file shows the exact block copy and disables Start exchange", async () => {
    await reachColumns("notes\nhello\n");
    await expect
      .element(
        page.getByTestId("verdict").getByText("This file cannot match yet"),
      )
      .toBeInTheDocument();
    await expect
      .element(page.getByRole("button", { name: "Start exchange" }))
      .toBeDisabled();

    // The verdict is announced from a separate stable polite region, not the
    // visible (presentation) alert.
    const verdict = document.querySelector('[data-testid="verdict"]');
    expect(verdict?.getAttribute("role")).toBeNull();
    expect(
      verdict?.querySelector('[role="alert"], [role="status"]'),
    ).toBeNull();
    const announcement = page.getByTestId("verdict-announcement");
    await expect
      .element(announcement)
      .toMatchTextContent(
        "No agreed linkage key can be satisfied by your columns",
      );
    expect(announcement.element().getAttribute("role")).toBe("status");
    expect(announcement.element().getAttribute("aria-live")).toBe("polite");
  });

  test("a partially-covered file shows the N-of-M copy and blocks launch", async () => {
    await reachColumns("first_name,notes\nAlice,vip\n");
    await expect
      .element(page.getByText("1 of 2 keys can match"))
      .toBeInTheDocument();
    // An exchange runs every agreed key, so the run boundary refuses this file --
    // and the launch says so here, where the operator can still act on it.
    await expect
      .element(page.getByRole("button", { name: "Start exchange" }))
      .toBeDisabled();
    await expect
      .element(page.getByTestId("launch-blocked-reason"))
      .toMatchTextContent("Cover the remaining agreed linkage keys above");
  });

  test("the pickers for missing columns come before the closed note to the partner", async () => {
    await reachColumns("first_name,notes\nAlice,vip\n");
    const mapper = page.getByText("Map a column to each missing field");
    await expect.element(mapper).toBeVisible();
    const note = page.getByRole("button", { name: "A note for your partner" });
    await expect.element(note).toBeVisible();
    await expect.element(note).toHaveAttribute("aria-expanded", "false");
    expect(mapper.element().compareDocumentPosition(note.element())).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );

    await note.click();
    const text = page.getByText("About the Alcove invitation you sent me:");
    await expect.element(text).toBeVisible();
    expect(getComputedStyle(text.element()).whiteSpace).toBe("pre-wrap");
  });

  test("a fully-covered file says so once, with no mapper", async () => {
    await reachColumns("first_name,last_name\nAlice,Smith\n");
    await expect
      .element(page.getByText("All 2 keys can match"))
      .toBeInTheDocument();
    expect(app.container.textContent).not.toContain("covered by your columns");
    // Nothing is missing, so the quick-fix mapper is absent.
    expect(
      page.getByText("Map a column to each missing field").query(),
    ).toBeNull();
    await expect
      .element(page.getByRole("button", { name: "Start exchange" }))
      .toBeEnabled();
  });

  test("mapping the missing fields flips partial -> all-clear and voices the announcement", async () => {
    // Both columns are unrecognized, so the file is blocked and the mapper offers
    // one Select per missing type.
    await reachColumns("alpha,beta\nAlice,Smith\n");
    await expect
      .element(
        page.getByTestId("verdict").getByText("This file cannot match yet"),
      )
      .toBeInTheDocument();
    await expect
      .element(page.getByText("Map a column to each missing field"))
      .toBeInTheDocument();

    // Map alpha -> First name: the field becomes satisfiable, so the verdict
    // advances to partial (proof the column was re-roled to linkage, not retyped).
    // The mapper is a native <select>, chosen via selectOptions.
    await userEvent.selectOptions(
      page.getByRole("combobox", { name: "First name", exact: true }),
      "alpha",
    );
    await expect
      .element(page.getByText("1 of 2 keys can match"))
      .toBeInTheDocument();
    await expect
      .element(page.getByTestId("verdict-announcement"))
      .toMatchTextContent(
        "1 of 2 linkage keys can be satisfied by your columns",
      );

    // Map beta -> Last name: every key satisfiable, block gone, launch enabled.
    await userEvent.selectOptions(
      page.getByRole("combobox", { name: "Last name", exact: true }),
      "beta",
    );
    await expect
      .element(page.getByText("All 2 keys can match"))
      .toBeInTheDocument();
    await expect
      .element(page.getByTestId("verdict-announcement"))
      .toMatchTextContent(
        "All 2 linkage keys can be satisfied by your columns",
      );
    await expect
      .element(page.getByRole("button", { name: "Start exchange" }))
      .toBeEnabled();
  });

  test("the step's region is mounted before its text, and says nothing holds the launch where nothing does", async () => {
    await reachColumns("first_name,last_name\nAlice,Smith\n");
    const region = page.getByTestId("verdict-announcement");
    await expect.element(region).toBeInTheDocument();
    expect(region.element().getAttribute("role")).toBe("status");
    expect(region.element().textContent).toBe("");
    // Nothing blocks, so the button is live and describes itself with nothing.
    const start = page.getByRole("button", { name: "Start exchange" });
    await expect.element(start).toBeEnabled();
    expect(start.element().getAttribute("aria-describedby")).toBeNull();
    await expect
      .poll(() => region.element().textContent)
      .toBe("All 2 linkage keys can be satisfied by your columns.");
  });

  test("a reason arising mid-session appears in the region already mounted", async () => {
    await reachColumns("first_name,last_name\nAlice,Smith\n");
    const region = page.getByTestId("verdict-announcement").element();
    expect(region.textContent).toBe("");

    // Retype both matching columns to Other: no key can match, so a gate the
    // operator opened themselves closes the launch after the step was mounted.
    for (const columnName of ["first_name", "last_name"]) {
      await userEvent.selectOptions(
        page.getByRole("combobox", {
          name: `Type for ${isolatedColumnName(columnName)}`,
          exact: true,
        }),
        "Other (not used for matching)",
      );
    }
    await expect
      .element(
        page.getByTestId("verdict").getByText("This file cannot match yet"),
      )
      .toBeInTheDocument();

    // The SAME node, not a replacement: a remounted region is a fresh one whose
    // text was present at mount, which is the announcement this fix exists to
    // avoid, and an identity check is the only thing that tells the two apart.
    const reason =
      "Set your columns to the missing field types above before you can start.";
    await expect
      .poll(() => region.textContent)
      .toBe(
        "This file cannot match yet. No agreed linkage key can be satisfied " +
          `by your columns yet. ${reason}`,
      );
    expect(page.getByTestId("verdict-announcement").element()).toBe(region);
    const start = page.getByRole("button", { name: "Start exchange" });
    await expect.element(start).toBeDisabled();
    const line = page.getByTestId("launch-blocked-reason").element();
    expect(line.textContent).toBe(reason);
    expect(
      document.getElementById(
        start.element().getAttribute("aria-describedby") ?? "",
      ),
    ).toBe(line);
  });

  test("a file with two identifier columns opens with one identifier and the launch open", async () => {
    // Inference makes the first identifier column the record identifier, so the
    // single-identifier rule does not close the launch.
    await reachColumns("id,identifier,first_name,last_name\n1,2,Alice,Smith\n");
    const start = page.getByRole("button", { name: "Start exchange" });
    await expect.element(start).toBeEnabled();
    expect(
      page.getByTestId("launch-blocked-reason").element().textContent,
    ).toBe("");
    expect(start.element().getAttribute("aria-describedby")).toBeNull();
  });

  test("a common ID that labels the result's rows is shown as the record identifier, not as matched on", async () => {
    await reachColumns("first_name,last_name,Medicaid ID\nAlice,Smith,M1\n");
    const useOf = (column: string) =>
      page
        .getByRole("combobox", {
          name: `How it is used: ${isolatedColumnName(column)}`,
          exact: true,
        })
        .element() as HTMLSelectElement;
    const shownUse = (column: string) =>
      useOf(column).selectedOptions[0].textContent;
    expect(shownUse("Medicaid ID")).toBe("Record identifier - not sent");
    expect(shownUse("last_name")).toBe("Used to match - not sent");
  });

  test("Reset to defaults restores the file-derived defaults", async () => {
    await reachColumns("first_name,last_name\nAlice,Smith\n");
    await expect
      .element(page.getByText("All 2 keys can match"))
      .toBeInTheDocument();

    // Retype first_name to a non-matching type via the grid, dropping a key.
    const typeSelect = page.getByRole("combobox", {
      name: `Type for ${isolatedColumnName("first_name")}`,
    });
    await userEvent.selectOptions(typeSelect, "Other (not used for matching)");
    await expect
      .element(page.getByText("1 of 2 keys can match"))
      .toBeInTheDocument();

    // Reset restores the default (file-derived) metadata: back to all-clear.
    await userEvent.click(
      page.getByRole("button", { name: "Reset to defaults" }),
    );
    const confirm = page.getByRole("dialog", { name: "Reset to defaults?" });
    await expect
      .element(confirm)
      .toMatchTextContent("every column's type and use");
    await userEvent.click(
      confirm.getByRole("button", { name: "Reset to defaults" }),
    );
    await expect
      .element(page.getByText("All 2 keys can match"))
      .toBeInTheDocument();
  });

  test("two identifier columns tie the conflict error to the offending Type controls", async () => {
    // Inference promotes one identifier and the grid's edits demote the previous
    // one, so the grid is mounted on metadata declaring both `id` and
    // `identifier` as identifiers, as an authored metadata block can.
    const twoIdentifiers = acceptorInitialColumnsState([
      "id",
      "identifier",
      "first_name",
      "last_name",
    ]).metadata.map((column) =>
      column.name === "identifier"
        ? { ...column, role: "identifier" as const, isPayload: true }
        : column,
    );
    function GridHarness({ initial }: { initial: Metadata }) {
      const [metadata, setMetadata] = useState(initial);
      return createElement(MetadataGrid, {
        metadata,
        onColumnType: (column, type) =>
          setMetadata(setColumnType(metadata, column, type).metadata),
        onColumnDisclosure: () => undefined,
        sendSummary: "",
      });
    }
    app.render(createElement(GridHarness, { initial: twoIdentifiers }));
    const conflict = page.getByTestId("identifier-conflict");
    await expect.element(conflict).toBeInTheDocument();
    const errorId = conflict.element().getAttribute("id");
    expect(errorId).toBeTruthy();

    // Both offending Type controls have the control-level error signal and
    // point their description at the visible error element. (exact: true, kept
    // because the labels here name `id` and `identifier`: the isolate closing
    // each name is what separates the two, and an inexact match would not say
    // whether it read that or the shorter name's prefix.)
    for (const columnName of ["id", "identifier"]) {
      const control = page.getByRole("combobox", {
        name: `Type for ${isolatedColumnName(columnName)}`,
        exact: true,
      });
      expect(control.element().getAttribute("aria-invalid")).toBe("true");
      expect(control.element().getAttribute("aria-describedby")).toBe(errorId);
    }

    // A non-identifier Type control has no stale error association.
    const bystander = page.getByRole("combobox", {
      name: `Type for ${isolatedColumnName("first_name")}`,
      exact: true,
    });
    expect(bystander.element().getAttribute("aria-invalid")).toBeNull();
    expect(bystander.element().getAttribute("aria-describedby")).toBeNull();

    // Retype one identifier to Other: the conflict clears and no control keeps a
    // stale aria-invalid/association.
    const idControl = page.getByRole("combobox", {
      name: `Type for ${isolatedColumnName("identifier")}`,
      exact: true,
    });
    await userEvent.selectOptions(idControl, "Other (not used for matching)");
    expect(page.getByTestId("identifier-conflict").query()).toBeNull();
    const survivor = page.getByRole("combobox", {
      name: `Type for ${isolatedColumnName("id")}`,
      exact: true,
    });
    expect(survivor.element().getAttribute("aria-invalid")).toBeNull();
    expect(survivor.element().getAttribute("aria-describedby")).toBeNull();
  });

  test("the ledger's You will send names the extra disclosed column, not the invitation's request", async () => {
    // The invitation requests no payload from the acceptor (acceptorTerms has no
    // payload.receive), so its terms name nothing to send. The file has an
    // unrecognized `comment` column the operator marks to send, so the acceptor
    // transmits it for matched rows. The ledger's "You will send" must name that
    // column (what actually leaves), not read "No additional columns" off the
    // inviter's empty request.
    await reachColumns("first_name,last_name,comment\nAlice,Smith,ok\n");
    await markSent("comment");
    const ledger = document.querySelector(
      'aside[aria-label="This exchange"]',
    ) as Element;
    // Assert the disclosed column appears in the send row's OWN value cell, not
    // merely somewhere in the ledger: find the ledger row whose label is "You will
    // send" and read its <dd>.
    const sendRow = Array.from(ledger.querySelectorAll("div")).find(
      (row) => row.querySelector("dt")?.textContent === "You will send",
    );
    expect(sendRow).toBeDefined();
    expect(sendRow?.querySelector("dd")?.textContent).toContain("comment");
    expect(sendRow?.querySelector("dd")?.textContent).not.toContain(
      "No additional columns",
    );
    // And the confirm step's own summary, the surface that already told the truth,
    // agrees -- the two no longer contradict.
    await expect
      .element(page.getByText("For each matched row: comment."))
      .toBeInTheDocument();
  });

  test("a column used to match can also be sent, and still matches", async () => {
    await reachColumns("first_name,last_name\nAlice,Smith\n");
    const control = page.getByRole("combobox", {
      name: `How it is used: ${isolatedColumnName("first_name")}`,
      exact: true,
    });
    await userEvent.selectOptions(
      control,
      "Used to match - sent to your partner",
    );
    await expect.element(control).toHaveValue("match-sent");
    await expect
      .element(page.getByText("For each matched row: first_name."))
      .toBeInTheDocument();
    await userEvent.click(page.getByRole("button", { name: "Start exchange" }));
    await vi.waitFor(() => expect(launchHarness.last).toBeDefined());
    expect(
      launchHarness.last?.edits?.metadata.find(
        (column) => column.name === "first_name",
      ),
    ).toMatchObject({ role: "linkage", isPayload: true });
  });

  test("a header the strip emptied is refused by that cause, notice beside it", async () => {
    // The acceptor's own browser read. A refused file never reaches the columns
    // step, so the notice for what that read changed is stated here, beside the
    // refusal the same read caused -- and the refusal names the removal, not the
    // trailing comma, which is not what happened to this header.
    window.location.hash = await encodeAcceptToken();
    app.render(createElement(WebAcceptorScreen));
    await userEvent.click(
      page.getByRole("button", { name: "Continue: consent & your file" }),
    );
    await consentAndName();
    const fileInput = document.querySelector('input[type="file"]');
    await userEvent.upload(
      page.elementLocator(fileInput as HTMLElement),
      // U+202E (right-to-left override) then U+2069 (pop directional isolate):
      // the whole of column 2's name, so the strip leaves it unnamed.
      csvFile("id,\u202E\u2069,city\n1,x,Springfield\n"),
    );
    await userEvent.click(
      page.getByRole("button", { name: "Accept and continue" }),
    );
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

  test("the confirm-columns step names the header positions the parse stripped", async () => {
    // The acceptor's own read: the file entry advances straight to this step, so
    // this is where what the parse removed has to be stated. Located by position,
    // never by echoing the header.
    await reachColumns(
      "first_name,last_name,no\u202Etes,post\nAlice,Smith,b,c\n",
    );
    await expect
      .element(
        page.getByText(
          "An invisible control character was removed from a column name",
        ),
      )
      .toBeInTheDocument();
    await expect
      .element(page.getByText("Column 3", { exact: false }))
      .toBeInTheDocument();
  });

  test("the ledger's send row shows a header as the step's panel does, and contains it", async () => {
    // The step's panel and this ledger row name the SAME disclosed set, side by
    // side on the one screen where the operator decides what leaves the machine, so
    // a header escaped in one and verbatim in the other reads two ways at once. The
    // row holds the step's isolation as characters instead: a ledger value is a
    // string sink, where no element can hold it.
    //
    // The file's header holds an override; the name every sink here shows
    // is the one the library's parse boundary stripped it from, so this drives
    // both halves at once -- what the acceptor's own read does to the header,
    // and how the row then shows it.
    const hostileHeader = "notes\u202Eevil";
    const sanitized = "notesevil";
    await reachColumns(
      `first_name,last_name,pre,${hostileHeader},post\nAlice,Smith,a,b,c\n`,
    );
    for (const column of ["pre", sanitized, "post"]) await markSent(column);
    const ledger = document.querySelector(
      'aside[aria-label="This exchange"]',
    ) as Element;
    const sendValue = Array.from(ledger.querySelectorAll("div"))
      .find((row) => row.querySelector("dt")?.textContent === "You will send")
      ?.querySelector("dd");
    expect(sendValue?.textContent).toBe(
      "Matched row numbers + " +
        ["pre", sanitized, "post"].map(isolatedColumnName).join(", "),
    );
    // And nowhere on the screen is the header's escaped form: the panel and this
    // row name the same set, so an escape on either is the disagreement this pins.
    expect(document.body.textContent).not.toContain(
      sanitizeForDisplay(hostileHeader),
    );
    // Nor the override itself, at any sink on the screen: what the boundary
    // removed cannot reach one.
    expect(document.body.textContent).not.toContain("\u202E");

    // And the isolate characters do the work the <bdi> does in the panel: the
    // names stay in the order the row lists them. Measured through a Range, since
    // the whole row is one text node with no element to take a box.
    const value = sendValue?.firstChild;
    expect(value).toBeInstanceOf(Text);
    expect(visualOrderWithin(value as Text, ["pre", "evil", "post"])).toEqual([
      "pre",
      "evil",
      "post",
    ]);
  });

  test("the step-3 ledger footer swaps to the local-only line", async () => {
    await reachColumns("first_name,last_name\nAlice,Smith\n");
    const ledger = document.querySelector('aside[aria-label="This exchange"]');
    expect(ledger?.textContent).toContain(
      "Column typing and cleaning stay on your device. Your partner sees " +
        "matches, never these settings.",
    );
    expect(ledger?.textContent).not.toContain(
      "The fields you match on are encrypted before they leave your machine.",
    );
  });

  test("Start exchange launches the minimal run stub holding the edited spec", async () => {
    await reachColumns("first_name,last_name\nAlice,Smith\n");
    await userEvent.click(page.getByRole("button", { name: "Start exchange" }));
    // The columns package's terminal stub -- the next package replaces it.
    await expect
      .element(page.getByRole("heading", { name: "Exchange in progress" }))
      .toBeInTheDocument();
  });

  test("the backlink returns to consent preserving the file, then re-enters reseeded", async () => {
    await reachColumns("first_name,last_name,comment\nAlice,Smith,ok\n");
    // The unrecognized comment column, marked to send; the columns step's "what
    // you will send" summary names it.
    await markSent("comment");
    await expect
      .element(page.getByText("For each matched row: comment."))
      .toBeInTheDocument();

    // Back to consent: the terms are gone from view but the file card survives
    // (consent + name + file all preserved on the consent step).
    await userEvent.click(
      page.getByRole("button", { name: "Choose a different file" }),
    );
    await expect
      .element(page.getByRole("heading", { level: 1 }))
      .toMatchTextContent("Consent & your file");
    await expect
      .element(page.getByText("cohort_intake.csv", { exact: true }))
      .toBeInTheDocument();
    // No re-parse happened on the way back.
    expect(
      page.getByRole("heading", { name: "Confirm your columns" }).query(),
    ).toBeNull();
  });

  test("the ledger's Cleaning row opens the acceptor's own cleaning editor", async () => {
    await reachColumns("first_name,last_name\nAlice,Smith\n");
    // The ledger's Customize row navigates to the cleaning sub-section (the
    // acceptor edits only its own standardization there), and the open tab's
    // row has aria-current.
    await userEvent.click(page.getByRole("button", { name: /Cleaning/ }));
    await expect
      .element(page.getByRole("heading", { name: "Cleaning" }))
      .toBeInTheDocument();
    expect(
      document.querySelector(
        'aside[aria-label="This exchange"] button[aria-current="true"]',
      )?.textContent,
    ).toContain("Cleaning");
    // Back returns to the columns confirm surface.
    await userEvent.click(
      page.getByRole("button", { name: "Back to Confirm your columns" }),
    );
    await expect
      .element(page.getByRole("heading", { name: "Confirm your columns" }))
      .toBeInTheDocument();
  });

  test("the acceptor's Cleaning tab edits the limit and last-name rule and flags a changed last name", async () => {
    await reachColumns("first_name,last_name\nAlice,Smith\n");
    await userEvent.click(page.getByRole("button", { name: /Cleaning/ }));
    await expandFieldCards();
    for (const title of [
      /^Most people who may share one value/,
      /^Drop a value beside a last name/,
    ])
      await userEvent.click(page.getByRole("button", { name: title }).first());
    // The default cleaning's rule on the first-name card.
    await expect
      .element(page.getByText("JANE", { exact: true }))
      .toBeInTheDocument();
    await expect
      .element(page.getByText("DOE", { exact: true }))
      .toBeInTheDocument();

    const limit = page
      .getByRole("textbox", { name: "Number of people" })
      .first();
    await userEvent.fill(limit, "3");
    await expect.element(limit).toHaveValue("3");

    await userEvent.click(
      page.getByPlaceholder("Type a last name and press Enter").first(),
    );
    await userEvent.keyboard("Roe{Enter}");
    await expect
      .element(
        page.getByText(
          'Your last-name cleaning turns "Roe" into "ROE", so it never matches. Enter "ROE" instead.',
        ),
      )
      .toBeInTheDocument();
    await expect.element(limit).toHaveValue("3");
  });

  test("the Cleaning tab sweeps coverage once for cleaning it holds, and keeps its step rows mounted", async () => {
    const compute = vi.spyOn(NonEmptyRateController.prototype, "compute");
    try {
      await reachColumns("first_name,last_name\nAlice,Smith\n");
      await userEvent.click(page.getByRole("button", { name: /Cleaning/ }));
      await expandFieldCards();
      await expect
        .element(page.getByText(/Across your whole file/).first())
        .toBeInTheDocument();
      const sweeps = compute.mock.calls.length;
      const stepRow = page.getByText("Trim whitespace").first().element();

      // Three of the sweep's 500 ms debounce periods with nothing edited: a
      // screen that restarted the sweep on each render sweeps again within one.
      await new Promise((resolve) => setTimeout(resolve, 1_500));
      expect(compute.mock.calls.length).toBe(sweeps);
      expect(stepRow.isConnected).toBe(true);
    } finally {
      compute.mockRestore();
    }
  });

  test("the run writes with the delimiter the file was read by at consent", async () => {
    await reachColumns("first_name,last_name\nAlice,Smith\n");

    // Back at consent the control is live again, but the rows the run holds
    // were read by comma, and returning forward does not read them again.
    window.history.back();
    await expect
      .element(page.getByRole("heading", { level: 1 }))
      .toMatchTextContent("Consent & your file");
    await userEvent.selectOptions(
      page.getByRole("combobox", { name: "How your file separates fields" }),
      "\t",
    );
    window.history.forward();
    await expect
      .element(page.getByRole("heading", { name: "Confirm your columns" }))
      .toBeInTheDocument();

    await userEvent.click(page.getByRole("button", { name: "Start exchange" }));
    await vi.waitFor(() => expect(lifecycleCalls).toHaveLength(1));
    expect(csvLoadHarness.called).toBe(1);
    expect(launchHarness.last?.csvDelimiter).toBe(",");
  });

  test("browser Back walks the acceptor steps in place, including the cleaning tab", async () => {
    await reachColumns("first_name,last_name\nAlice,Smith\n");
    await userEvent.click(page.getByRole("button", { name: /Cleaning/ }));
    await expect
      .element(page.getByRole("heading", { name: "Cleaning" }))
      .toBeInTheDocument();

    // Back leaves the Cleaning tab for the columns confirm surface -- the
    // sub-section is part of the restored position, not just the step.
    window.history.back();
    await expect
      .element(page.getByRole("heading", { name: "Confirm your columns" }))
      .toBeInTheDocument();

    // Back again lands on consent with every input intact: the file card, the
    // name, and the checked consent all survive in place.
    window.history.back();
    await expect
      .element(page.getByRole("heading", { level: 1 }))
      .toMatchTextContent("Consent & your file");
    await expect
      .element(page.getByText("cohort_intake.csv", { exact: true }))
      .toBeInTheDocument();
    await expect
      .element(page.getByLabelText("Your name"))
      .toHaveValue("Sam Alvarez");

    // Forward reverses the same transitions, back into the Cleaning tab, and
    // the file was never re-parsed along the way (one parse at Accept).
    window.history.forward();
    await expect
      .element(page.getByRole("heading", { name: "Confirm your columns" }))
      .toBeInTheDocument();
    window.history.forward();
    await expect
      .element(page.getByRole("heading", { name: "Cleaning" }))
      .toBeInTheDocument();
    expect(csvLoadHarness.called).toBe(1);
  });
});

describe("acceptor columns step: several Common ID fields", () => {
  const terms: LinkageTerms = {
    ...acceptorTerms,
    linkageFields: [
      { name: 'Medicaid "number"', type: "common_id" },
      { name: "case number", type: "common_id" },
    ],
    linkageKeys: [
      { name: "medicaid", elements: [{ field: 'Medicaid "number"' }] },
      { name: "case", elements: [{ field: "case number" }] },
    ],
  };
  const columns = ["CIN", "program_no", "notes"];
  const columnRows = [Object.fromEntries(columns.map((c) => [c, "x"]))];

  const initial: AcceptorScreenState = {
    ...ACCEPTOR_SCREEN_INITIAL,
    columnsState: acceptorInitialColumnsState(columns),
  };

  function LiveStep() {
    const [state, dispatch] = useReducer(acceptorScreenReducer, initial);
    const columnsState =
      state.columnsState ?? acceptorInitialColumnsState(columns);
    const editorState = acceptorColumnsEditorState(
      columnsState,
      terms,
      columnRows,
    );
    const noop = () => undefined;
    return createElement(AcceptorColumnsStep, {
      linkageTerms: terms,
      columns,
      sanitizedColumnPositions: [],
      columnsState,
      editorState,
      verdict: acceptorVerdict(columns, terms, editorState),
      onMetadataChange: noop,
      onRemap: ({ type, field }, column) =>
        dispatch({
          type: "column-remapped",
          semanticType: type,
          ...(field !== undefined ? { field } : {}),
          column,
        }),
      onReset: noop,
      onLaunch: noop,
      onBack: noop,
    });
  }

  test("each is chosen a column by its name, and the launch opens once both are", async () => {
    app.render(createElement(LiveStep));
    const medicaid = page.getByRole("combobox", {
      name: 'Common ID "Medicaid \\"number\\""',
      exact: true,
    });
    const caseNumber = page.getByRole("combobox", {
      name: 'Common ID "case number"',
      exact: true,
    });
    const start = page.getByRole("button", { name: "Start exchange" });
    await expect.element(medicaid).toHaveValue("");
    await expect.element(caseNumber).toHaveValue("");

    await userEvent.selectOptions(caseNumber, "CIN");
    await expect.element(caseNumber).toHaveValue("CIN");
    await expect.element(medicaid).toHaveValue("");
    await expect.element(start).toBeDisabled();

    await userEvent.selectOptions(medicaid, "program_no");
    await expect
      .element(page.getByText("All 2 keys can match"))
      .toBeInTheDocument();
    await expect.element(start).toBeEnabled();
    await expect
      .element(page.getByText("Columns you mapped to missing fields"))
      .toBeInTheDocument();
    await expect
      .element(page.getByText("What you will send to your partner"))
      .toBeInTheDocument();
  });

  test("a column picked by mistake is changed where it was picked", async () => {
    app.render(createElement(LiveStep));
    const medicaid = page.getByRole("combobox", {
      name: 'Common ID "Medicaid \\"number\\""',
      exact: true,
    });
    await expect.element(medicaid).toHaveValue("");
    (medicaid.element() as HTMLElement).focus();
    await userEvent.selectOptions(medicaid, "notes");
    await expect.element(medicaid).toHaveValue("notes");
    await expect.element(medicaid).toHaveFocus();
    const notesType = page.getByRole("combobox", {
      name: `Type for ${isolatedColumnName("notes")}`,
    });
    await expect.element(notesType).toHaveValue("common_id");

    await userEvent.selectOptions(medicaid, "program_no");
    await expect.element(medicaid).toHaveValue("program_no");
    await expect.element(notesType).not.toHaveValue("common_id");
  });
});

describe("acceptor columns step: one column name across the screen", () => {
  // The screen where the operator decides what leaves the machine names the same
  // header in four places -- the grid row, the grid's two control labels, and the
  // disclosed-columns panel -- and they have to be the same name. These names are
  // the operator's own CSV header, so they are shown verbatim inside a bidi
  // isolate rather than escaped; what the isolate contains and what it does not is
  // on @components/ColumnName.
  function mountStep(columns: Array<string>) {
    const rows = [Object.fromEntries(columns.map((c) => [c, "x"]))];
    const columnsState = seededWithUnrecognizedSent(columns);
    const editorState = acceptorColumnsEditorState(
      columnsState,
      acceptorTerms,
      rows,
    );
    const noop = () => undefined;
    app.render(
      createElement(AcceptorColumnsStep, {
        linkageTerms: acceptorTerms,
        columns,
        sanitizedColumnPositions: [],
        columnsState,
        editorState,
        verdict: acceptorVerdict(columns, acceptorTerms, editorState),
        onMetadataChange: noop,
        onRemap: noop,
        onReset: noop,
        onLaunch: noop,
        onBack: noop,
      }),
    );
  }

  /** The grid's row headers, in row order. */
  function rowHeaderNames(): Array<string> {
    return [...app.container.querySelectorAll('th[scope="row"]')].map(
      (element) => element.textContent,
    );
  }

  test("a header holding a bidi override reads alike in the grid row and the panel", async () => {
    // A right-to-left override (U+202E) and a zero-width joiner (U+200D): the two
    // classes that make a name read differently from its bytes. The name is
    // unrecognized and marked to send -- the disclosed set -- while
    // first_name/last_name satisfy both keys, so the "What you will send" panel
    // renders instead of the mapper.
    const bidiColumn = "notes\u202Eevil\u200D";
    mountStep(["first_name", "last_name", bidiColumn]);
    await expect
      .element(page.getByText("For each matched row:", { exact: false }))
      .toBeInTheDocument();

    // The grid's row header and the panel's entry are the SAME string, and it is
    // the header the operator's file has -- the disagreement this pins is a
    // name that reads one way in the row the operator marks and another in the
    // sentence stating what that mark sends.
    const panel = page
      .getByText("For each matched row:", { exact: false })
      .element();
    expect(rowHeaderNames()).toEqual(["first_name", "last_name", bidiColumn]);
    expect(panel.textContent).toBe(`For each matched row: ${bidiColumn}.`);

    // Both sit in a <bdi> the browser actually isolates, which is what keeps the
    // override off the copy around them: asserted through the computed style, so
    // a <bdi> the engine does not isolate fails here rather than passing on the
    // element name alone.
    const isolates = [...app.container.querySelectorAll("bdi")];
    expect(isolates.map((element) => element.textContent)).toEqual([
      "first_name",
      "last_name",
      bidiColumn,
      bidiColumn,
    ]);
    for (const element of isolates) {
      expect(getComputedStyle(element).unicodeBidi).toBe("isolate");
    }

    // The two control labels are strings, so they have the isolate as characters
    // instead. Read off the DOM rather than through a role query, since what is
    // pinned is the label the app emits.
    const labels = [
      ...app.container.querySelectorAll("[aria-label^='Type for ']"),
      ...app.container.querySelectorAll("[aria-label^='How it is used: ']"),
    ].map((element) => element.getAttribute("aria-label"));
    expect(labels).toContain(`Type for ${isolatedColumnName(bidiColumn)}`);
    expect(labels).toContain(
      `How it is used: ${isolatedColumnName(bidiColumn)}`,
    );

    // And nothing anywhere on the step shows the escaped form -- the whole step,
    // not one panel, since what holds the surfaces together is that none of them
    // escapes: a single site put back on sanitizeForDisplay fails here.
    expect(app.container.textContent).not.toContain(
      sanitizeForDisplay(bidiColumn),
    );
  });

  test("the quick-fix mapper offers the header isolated and binds it raw", async () => {
    // Neither column infers to a linkage type, so the mapper takes the panel's
    // slot with one native select per missing field. An <option> cannot hold a
    // <bdi>, so its label has the isolate as characters -- while its VALUE
    // stays the raw header, since that is the identity the remap binds and a
    // display form there would bind a column the file does not have.
    const bidiColumn = "notes\u202Eevil";
    mountStep([bidiColumn, "other"]);
    await expect
      .element(page.getByText("Map a column to each missing field"))
      .toBeInTheDocument();

    const options = [...app.container.querySelectorAll("option")].filter(
      (option) => option.value !== "",
    );
    expect(options.map((option) => option.value)).toContain(bidiColumn);
    expect(options.map((option) => option.textContent)).toContain(
      isolatedColumnName(bidiColumn),
    );
  });

  test("a header behind an unmatched PDI reorders the panel's own sentence", async () => {
    // The isolate class is the isolation's residual (UAX #9 BD9/X6a); this panel's
    // copy sits in one text block with the names, so the residual is reachable here
    // (other sinks of that shape are measured in inviterSharing). The unmatched
    // PDI ends the <bdi>'s isolation after "pre", so the override written after that
    // break moves the name's tail past the name listed after it -- within the trust
    // basis @components/ColumnName records: these are the operator's own headers.
    const residual = "pre\u2069mid\u202Eevil";
    mountStep(["first_name", "last_name", residual, "post"]);
    await expect
      .element(page.getByText("For each matched row:", { exact: false }))
      .toBeInTheDocument();
    const panel = page
      .getByText("For each matched row:", { exact: false })
      .element();
    expect(visualOrderWithin(panel, ["pre", "evil", "post"])).toEqual([
      "pre",
      "post",
      "evil",
    ]);
  });

  test("two long headers sharing a prefix stay distinct in the grid", async () => {
    // Why the grid isolates rather than escapes: sanitizeForDisplay bounds its
    // OUTPUT, and a code point past U+00FF escapes to six characters, so two
    // schema-valid headers (MAX_NAME_LENGTH is 256) sharing a long non-Latin
    // prefix collapse to the same truncated string -- the equality below. An
    // operator reading that would be marking two grid rows that look like one.
    const sharedPrefix = "\u0444".repeat(45);
    const first = `${sharedPrefix}_a`;
    const second = `${sharedPrefix}_b`;
    expect(sanitizeForDisplay(first)).toBe(sanitizeForDisplay(second));

    mountStep(["first_name", "last_name", first, second]);
    await expect
      .element(page.getByText("For each matched row:", { exact: false }))
      .toBeInTheDocument();

    expect(rowHeaderNames()).toEqual([
      "first_name",
      "last_name",
      first,
      second,
    ]);
    // Whole and unescaped, so a non-Latin header displays as itself on the
    // operator's own authoring surface rather than as a run of escapes.
    expect(app.container.textContent).not.toContain("\\u0444");
  });

  // What the checks below measure is ORDER, not layout: an unterminated RLE or RLI
  // still shifts the glyphs after it along the line, isolated or not. And what
  // contains a class whose order holds either way is the computed
  // `unicode-bidi: isolate` asserted above and the PDI semantics ColumnName cites
  // (UAX #9), neither of which this measurement stands in for.
  const RIGHT_TO_LEFT_OVERRIDE = "\u202E";

  function namesCarrying(marker: string): Array<string> {
    return ["pre", `notes${marker}evil`, "post"];
  }

  const PANEL_NAMES = namesCarrying(RIGHT_TO_LEFT_OVERRIDE);

  /** The visual order of the three names in the sentence the panel renders, laid
   * out with none of the isolation the panel gives them. */
  async function unisolatedVisualOrder(marker: string): Promise<Array<string>> {
    app.render(
      createElement(
        "p",
        null,
        "For each matched row: ",
        ...namesCarrying(marker).flatMap((name, index) => [
          index > 0 ? ", " : "",
          createElement("span", { key: name }, name),
        ]),
        ".",
      ),
    );
    await expect
      .element(page.getByText("For each matched row:", { exact: false }))
      .toBeInTheDocument();
    const paragraph = app.container.querySelector("p") as Element;
    return visualOrderWithin(paragraph, ["pre", "evil", "post"]);
  }

  test("an unterminated override leaves the names beside it where the panel lists them", async () => {
    mountStep(["first_name", "last_name", ...PANEL_NAMES]);
    await expect
      .element(page.getByText("For each matched row:", { exact: false }))
      .toBeInTheDocument();
    const panel = page
      .getByText("For each matched row:", { exact: false })
      .element();
    expect(visualOrderWithin(panel, ["pre", "evil", "post"])).toEqual([
      "pre",
      "evil",
      "post",
    ]);
  });

  test("the same measurement sees the reordering the isolation prevents", async () => {
    // The control for the check above: it asserts a layout property, and is worth
    // nothing unless the instrument can see that property break. Stripped of the
    // isolation the panel renders them with, the same names in the same sentence
    // come out in a visual order the DOM does not hold -- the override moves
    // "evil" past the name listed after it.
    expect(await unisolatedVisualOrder(RIGHT_TO_LEFT_OVERRIDE)).toEqual([
      "pre",
      "post",
      "evil",
    ]);
  });

  // Why that pair uses an RLO and no other class: with all-Latin neighbours in an
  // LTR sentence, each class below leaves the names where the panel lists them even
  // unisolated, so an order assertion on it would hold with the isolation gone and
  // measure nothing.
  const OTHER_UNCLOSED_CLASSES = [
    { className: "a left-to-right override (U+202D)", marker: "\u202D" },
    { className: "a right-to-left embedding (U+202B)", marker: "\u202B" },
    { className: "a left-to-right embedding (U+202A)", marker: "\u202A" },
    { className: "a right-to-left isolate (U+2067)", marker: "\u2067" },
    { className: "a left-to-right isolate (U+2066)", marker: "\u2066" },
    { className: "a first-strong isolate (U+2068)", marker: "\u2068" },
    { className: "a stray PDF (U+202C)", marker: "\u202C" },
  ];

  test.each(OTHER_UNCLOSED_CLASSES)(
    "$className leaves the names where the panel lists them, unisolated",
    async ({ marker }) => {
      expect(await unisolatedVisualOrder(marker)).toEqual([
        "pre",
        "evil",
        "post",
      ]);
    },
  );
});

describe("acceptor columns step: the send summary is gated on the inviting party receiving a result", () => {
  // The payload step transmits only to a partner entitled to the result, putting an
  // empty message on the wire otherwise, so an invitation that gives the inviting
  // party no result sends no column whatever this operator marks here. This is the
  // screen where those marks are being set, so a summary listing them would promise
  // a disclosure the run does not make at the moment the operator is deciding it.
  //
  // The acceptor's partner IS the inviting party, so the fact is the invitation's own
  // expectsOutput -- the same fact the consent screen's outbound block reads
  // (apps/web/test/browser/invitationTerms.test.ts pins it there), rendering the same
  // sentence from @alcove/consent.
  const noResultForInviter: LinkageTerms = {
    ...acceptorTerms,
    output: { expectsOutput: false, shareWithPartner: true },
  };
  // Spelled out rather than imported, so a copy edit fails here as it does on the
  // consent screen instead of moving both assertions at once.
  const noPayloadSentence =
    "Your partner receives no result from this exchange, so no columns are " +
    "sent to them, whatever your file contains.";

  // A file whose columns cover both keys and disclose one payload column, so the
  // send summary renders (not the mapper) with a non-empty set to suppress.
  function mountStep(linkageTerms: LinkageTerms) {
    const columns = ["first_name", "last_name", "risk_score"];
    const rows = [Object.fromEntries(columns.map((c) => [c, "x"]))];
    const columnsState = seededWithUnrecognizedSent(columns);
    const editorState = acceptorColumnsEditorState(
      columnsState,
      linkageTerms,
      rows,
    );
    const noop = () => undefined;
    app.render(
      createElement(AcceptorColumnsStep, {
        linkageTerms,
        columns,
        sanitizedColumnPositions: [],
        columnsState,
        editorState,
        verdict: acceptorVerdict(columns, linkageTerms, editorState),
        onMetadataChange: noop,
        onRemap: noop,
        onReset: noop,
        onLaunch: noop,
        onBack: noop,
      }),
    );
  }

  test("the disclosed set is not listed, and the panel states why", async () => {
    mountStep(noResultForInviter);
    // Under the same caption the list takes, so the fact occupies the panel rather
    // than leaving it blank.
    await expect
      .element(page.getByText("What you will send to your partner"))
      .toBeInTheDocument();
    expect(app.container.textContent).toContain(noPayloadSentence);
    expect(app.container.textContent).not.toContain("For each matched row:");
    // The step's own lead-in drops its "except the columns ..." clause with the disclosure it would have promised.
    expect(app.container.textContent).toContain(
      "Nothing here is sent to your partner.",
    );
    // And the spoken account with it: the grid's live region at the disclosure
    // controls is what a screen-reader user hears when they mark a column, and a
    // region still naming the set would leave one operator told nothing is sent
    // while another is told their columns are, on the same screen. Queried by
    // testid because the sentence is on this screen twice -- here and in the
    // visible panel above -- so a getByText would not say which one it read.
    const announcement = page.getByTestId("disclosure-summary-announcement");
    await expect.element(announcement).toMatchTextContent(noPayloadSentence);
    expect(announcement.element().textContent).not.toContain("risk_score");
  });

  test("a two-sided invitation still lists the disclosed set", async () => {
    // The direction is the whole of the gate: the same file and marks under terms
    // that give the inviting party a result render the list in full.
    mountStep(acceptorTerms);
    // Awaited first: the announcement is debounced, so settling it here is what
    // puts the spoken copy inside the container check below rather than reading it
    // while the region is still empty.
    await expect
      .element(page.getByTestId("disclosure-summary-announcement"))
      .toMatchTextContent(
        `Columns sent to your partner: ${isolatedColumnName("risk_score")}.`,
      );
    expect(app.container.textContent).not.toContain(noPayloadSentence);
    await expect
      .element(page.getByText("For each matched row:", { exact: false }))
      .toMatchTextContent("risk_score");
    expect(app.container.textContent).toContain(
      'Nothing here is sent to your partner except the columns set to a use ending "sent to your partner".',
    );
  });

  test("the acceptor's own withheld result does not suppress its send", async () => {
    // The direction control. Terms that share nothing back still have this party
    // sending -- the inviting party receives -- so a panel gated on the mirrored
    // field (this party's own receipt) would hide a disclosure that does happen,
    // which is the one way to get the direction wrong that costs the operator
    // something.
    mountStep({
      ...acceptorTerms,
      output: { expectsOutput: true, shareWithPartner: false },
    });
    // The region reads the same field as the panel, so the control holds for the
    // spoken copy too: silence here would be the suppression that costs most, an
    // operator hearing nothing where a disclosure does happen.
    await expect
      .element(page.getByTestId("disclosure-summary-announcement"))
      .toMatchTextContent(
        `Columns sent to your partner: ${isolatedColumnName("risk_score")}.`,
      );
    expect(app.container.textContent).not.toContain(noPayloadSentence);
    await expect
      .element(page.getByText("For each matched row:", { exact: false }))
      .toMatchTextContent("risk_score");
  });
});

describe("acceptor columns step: an invitation that lists no columns to receive", () => {
  // An invitation holding a present-but-empty `payload.receive` is the inviting
  // party listing no column to receive. The library offers the marked columns
  // to that party's run as a terms change, so the step states them and leaves
  // the launch open.
  const acceptsNoColumns: LinkageTerms = {
    ...acceptorTerms,
    payload: { receive: [] },
  };

  // The name fields satisfy both keys and the unrecognized column is marked to
  // send, so nothing else can close the launch. That column has a bidi override
  // (U+202E) because the notice names it beside the grid row it describes, and
  // the two must name it alike.
  const bidiColumn = "notes\u202Eevil";

  function mountStep(linkageTerms: LinkageTerms) {
    const columns = ["first_name", "last_name", bidiColumn];
    const rows = [Object.fromEntries(columns.map((c) => [c, "x"]))];
    const columnsState = seededWithUnrecognizedSent(columns);
    const editorState = acceptorColumnsEditorState(
      columnsState,
      linkageTerms,
      rows,
    );
    const noop = () => undefined;
    app.render(
      createElement(AcceptorColumnsStep, {
        linkageTerms,
        columns,
        sanitizedColumnPositions: [],
        columnsState,
        editorState,
        verdict: acceptorVerdict(columns, linkageTerms, editorState),
        onMetadataChange: noop,
        onRemap: noop,
        onReset: noop,
        onLaunch: noop,
        onBack: noop,
      }),
    );
  }

  test("names the column as the grid does and leaves the launch open", async () => {
    mountStep(acceptsNoColumns);
    await expect
      .element(
        page.getByText("Your partner's invitation lists no columns to receive"),
      )
      .toBeInTheDocument();

    // The notice names the column exactly as its grid row does -- isolated,
    // never escaped. An entry reading differently from the row it points at is
    // the failure here.
    const item = app.container.querySelector<HTMLElement>("li bdi");
    expect(item?.textContent).toBe(bidiColumn);
    const rowHeaders = [
      ...app.container.querySelectorAll('th[scope="row"]'),
    ].map((element) => element.textContent);
    expect(rowHeaders).toContain(bidiColumn);
    expect(app.container.textContent).not.toContain(
      sanitizeForDisplay(bidiColumn),
    );
    expect(app.container.textContent).toContain(
      "Before any data is sent, your partner's run is asked to accept the " +
        "difference; a partner that cannot answer stops the exchange there.",
    );

    const start = page.getByRole("button", { name: "Start exchange" });
    await expect.element(start).toBeEnabled();
    expect(start.element().getAttribute("aria-describedby")).toBeNull();
    expect(app.container.textContent).not.toContain("before you can start");
  });

  test("an invitation that declares no payload set shows no notice", async () => {
    // The same file and marks under an invitation that names no payload set
    // render no notice and no reason, and the launch stays available.
    mountStep(acceptorTerms);
    await expect
      .element(page.getByRole("button", { name: "Start exchange" }))
      .toBeEnabled();
    expect(
      page
        .getByText("Your partner's invitation lists no columns to receive")
        .query(),
    ).toBeNull();
    expect(app.container.textContent).not.toContain("before you can start");
    // Silent, not absent: the region stands ready for a reason arising later.
    await expect
      .element(page.getByTestId("launch-blocked-reason"))
      .toBeInTheDocument();
    expect(
      page
        .getByRole("button", { name: "Start exchange" })
        .element()
        .getAttribute("aria-describedby"),
    ).toBeNull();
  });
});

describe("acceptor columns step: what its live region says", () => {
  const columns = ["first_name", "last_name"];
  const columnsState = acceptorInitialColumnsState(columns);
  const editorState = acceptorColumnsEditorState(columnsState, acceptorTerms, [
    { first_name: "x", last_name: "" },
  ]);
  const blank = [{ name: "last_name", type: "last_name" as const }];
  const noop = () => undefined;
  const step = (
    holds: Pick<
      ComponentProps<typeof AcceptorColumnsStep>,
      "stoppedByBlank" | "connectionBlocked" | "deduplicatePairRefused"
    >,
  ) =>
    app.render(
      createElement(AcceptorColumnsStep, {
        linkageTerms: acceptorTerms,
        columns,
        sanitizedColumnPositions: [],
        columnsState,
        editorState,
        verdict: acceptorVerdict(columns, acceptorTerms, editorState),
        onMetadataChange: noop,
        onRemap: noop,
        onReset: noop,
        onLaunch: noop,
        onBack: noop,
        ...holds,
      }),
    );
  const PROBLEM =
    `Problem: Column "${isolatedColumnName("last_name")}" produces no last ` +
    "name in any row, so it cannot be used for matching. Choose a corrected " +
    'file, or tick "May be blank" beside the column.';
  const ALL_MATCH = "All 2 linkage keys can be satisfied by your columns.";
  const reasonShown = () =>
    page.getByTestId("launch-blocked-reason").element().textContent;
  const spoken = () =>
    new Promise((resolve) => setTimeout(resolve, AFTER_OTHER_LINES_MS + 500));

  /** What is heard from here on, but for the columns that will be sent. */
  function listen(): () => Array<string> {
    const listening = listenForStatus();
    onTestFinished(() => listening.stop());
    return () =>
      listening
        .heard()
        .filter((text) => !text.startsWith("No columns will be"));
  }

  test("allowing a blank column speaks the reason that waited behind it", async () => {
    step({ stoppedByBlank: blank, connectionBlocked: true });
    const heard = listen();
    await spoken();
    expect(heard()).toEqual([PROBLEM]);
    const region = page.getByTestId("verdict-announcement").element();

    step({ stoppedByBlank: [], connectionBlocked: true });
    await spoken();
    expect(reasonShown()).toContain("SFTP connection");
    expect(heard().slice(1)).toEqual([`${ALL_MATCH} ${reasonShown()}`]);
    expect(page.getByTestId("verdict-announcement").element()).toBe(region);
  });

  test("a reason ranked above the blank column comes after it, in one text", async () => {
    step({ stoppedByBlank: blank, deduplicatePairRefused: true });
    const heard = listen();
    await spoken();
    expect(reasonShown()).toContain("duplicate-matching settings");
    expect(heard()).toEqual([`${PROBLEM} ${reasonShown()}`]);
  });

  test("a check that finds the blank column again has it spoken again, once", async () => {
    step({ stoppedByBlank: blank });
    const heard = listen();
    await spoken();
    step({ stoppedByBlank: [] });
    await spoken();
    step({ stoppedByBlank: blank });
    await spoken();
    expect(heard()).toEqual([PROBLEM, ALL_MATCH, PROBLEM]);
  });
});

describe("acceptor columns step: the single record identifier hint", () => {
  const hint =
    "Only one column can be the record identifier. Choose a single column " +
    "that you can use to import the data back into your system.";
  const columns = ["id", "identifier", "first_name", "last_name"];

  function mountStep(metadata: Metadata) {
    const rows = [Object.fromEntries(columns.map((c) => [c, "x"]))];
    const columnsState: AcceptorColumnsState = {
      ...acceptorInitialColumnsState(columns),
      metadata,
    };
    const editorState = acceptorColumnsEditorState(
      columnsState,
      acceptorTerms,
      rows,
    );
    const noop = () => undefined;
    app.render(
      createElement(AcceptorColumnsStep, {
        linkageTerms: acceptorTerms,
        columns,
        sanitizedColumnPositions: [],
        columnsState,
        editorState,
        verdict: acceptorVerdict(columns, acceptorTerms, editorState),
        onMetadataChange: noop,
        onRemap: noop,
        onReset: noop,
        onLaunch: noop,
        onBack: noop,
      }),
    );
  }

  test("shows beside the grid when two columns are the record identifier", async () => {
    // Inference promotes one identifier, so the second is declared here, as an
    // authored metadata block can.
    mountStep(
      acceptorInitialColumnsState(columns).metadata.map((column) =>
        column.name === "identifier"
          ? { ...column, role: "identifier" as const, isPayload: false }
          : column,
      ),
    );
    await expect
      .element(page.getByTestId("identifier-conflict"))
      .toHaveTextContent(hint);
    await expect
      .element(page.getByTestId("launch-blocked-reason"))
      .toHaveTextContent(
        "Choose a single record identifier column above before you can start.",
      );
  });

  test("is absent with one record identifier", async () => {
    mountStep(acceptorInitialColumnsState(columns).metadata);
    await expect
      .element(page.getByRole("button", { name: "Start exchange" }))
      .toBeEnabled();
    expect(page.getByTestId("identifier-conflict").query()).toBeNull();
    expect(app.container.textContent).not.toContain(hint);
  });
});

describe("acceptor columns step: the notice for a replaced record identifier", () => {
  const columns = ["id", "identifier", "notes", "last_name"];
  const rows = [Object.fromEntries(columns.map((c) => [c, "x"]))];
  const notice = demotionNotice(["id"]);
  const initial: AcceptorScreenState = {
    ...ACCEPTOR_SCREEN_INITIAL,
    acquired: {
      fileName: "people.csv",
      sizeBytes: 64,
      columns,
      rawRows: rows,
      rowCount: rows.length,
    },
    columnsState: acceptorInitialColumnsState(columns),
  };

  function LiveStep() {
    const [state, dispatch] = useReducer(acceptorScreenReducer, initial);
    const [allowed, setAllowed] = useState<Array<string>>([]);
    const columnsState =
      state.columnsState ?? acceptorInitialColumnsState(columns);
    const editorState = acceptorColumnsEditorState(
      columnsState,
      acceptorTerms,
      rows,
    );
    const noop = () => undefined;
    return createElement(AcceptorColumnsStep, {
      linkageTerms: acceptorTerms,
      columns,
      sanitizedColumnPositions: [],
      columnsState,
      editorState,
      verdict: acceptorVerdict(columns, acceptorTerms, editorState),
      blankColumns: {
        blank: [{ name: "notes", type: "ssn" }],
        allowed,
        onAllowed: (column, allow) => setAllowed(allow ? [column] : []),
      },
      onMetadataChange: (metadata) =>
        dispatch({ type: "metadata-changed", metadata }),
      onRemap: ({ type, field }, column) =>
        dispatch({
          type: "column-remapped",
          semanticType: type,
          ...(field !== undefined ? { field } : {}),
          column,
        }),
      onReset: () => dispatch({ type: "columns-reset" }),
      onLaunch: noop,
      onBack: noop,
    });
  }

  const use = (column: string) =>
    page.getByRole("combobox", {
      name: `How it is used: ${isolatedColumnName(column)}`,
      exact: true,
    });

  const liveRegionsSayingIt = () =>
    [
      ...document.querySelectorAll(
        '[aria-live], [role="status"], [role="alert"]',
      ),
    ].filter((region) => region.textContent.includes(notice));

  async function replaceTheRecordIdentifier() {
    await userEvent.selectOptions(use("identifier"), "identifier");
    await expect.element(page.getByText(notice)).toBeInTheDocument();
  }

  test("is shown under the table and announced once", async () => {
    app.render(createElement(LiveStep));
    await expect.element(use("id")).toHaveValue("identifier");
    const politeUnderTable = app.container.querySelector(
      'p[aria-live="polite"]',
    );
    expect(politeUnderTable?.textContent).toBe("");

    await replaceTheRecordIdentifier();

    await expect.element(use("id")).toHaveValue("ignored");
    const line = page.getByText(notice).element();
    expect(line).toBe(politeUnderTable);
    expect(line.getBoundingClientRect().height).toBeGreaterThan(1);
    expect(line.getBoundingClientRect().width).toBeGreaterThan(1);
    await new Promise((resolve) =>
      setTimeout(resolve, AFTER_OTHER_LINES_MS * 2),
    );
    expect(liveRegionsSayingIt()).toEqual([line]);
  });

  test.each([
    [
      "another column's use is changed",
      () => userEvent.selectOptions(use("notes"), "payload"),
    ],
    [
      "a column is chosen for a missing field",
      () =>
        userEvent.selectOptions(
          page.getByRole("combobox", { name: "First name", exact: true }),
          "notes",
        ),
    ],
    [
      "a column is allowed to be blank",
      () => userEvent.click(page.getByRole("checkbox")),
    ],
    [
      "the columns are reset",
      async () => {
        await userEvent.click(
          page.getByRole("button", { name: "Reset to defaults" }),
        );
        await userEvent.click(
          page
            .getByRole("dialog", { name: "Reset to defaults?" })
            .getByRole("button", { name: "Reset to defaults" }),
        );
      },
    ],
  ])("is cleared when %s", async (_, edit) => {
    app.render(createElement(LiveStep));
    await replaceTheRecordIdentifier();

    await edit();

    await expect.element(page.getByText(notice)).not.toBeInTheDocument();
  });
});

describe("acceptor columns step: a key whose cleaning drops every record", () => {
  // The parse_date input format omits the year, so the key's pipeline drops
  // every record whatever the file holds.
  const deadKeyTerms: LinkageTerms = {
    ...acceptorTerms,
    linkageFields: [{ name: "dob", type: "date_of_birth" }],
    linkageKeys: [
      {
        name: "d",
        elements: [
          {
            field: "dob",
            transform: [
              { function: "parse_date", params: { inputFormat: "MM/DD" } },
            ],
          },
        ],
      },
    ],
  };
  const columns = ["date_of_birth"];

  test("is an error that says the exchange cannot start", async () => {
    const rows = [{ date_of_birth: "x" }];
    const columnsState = acceptorInitialColumnsState(columns);
    const editorState = acceptorColumnsEditorState(
      columnsState,
      deadKeyTerms,
      rows,
    );
    const noop = () => undefined;
    app.render(
      createElement(AcceptorColumnsStep, {
        linkageTerms: deadKeyTerms,
        columns,
        sanitizedColumnPositions: [],
        columnsState,
        editorState,
        verdict: acceptorVerdict(columns, deadKeyTerms, editorState),
        onMetadataChange: noop,
        onRemap: noop,
        onReset: noop,
        onLaunch: noop,
        onBack: noop,
      }),
    );

    const notice = page.getByRole("note", {
      name: "A linkage key's rule drops every record",
    });
    await expect
      .element(notice)
      .toMatchTextContent(
        "This key's cleaning rule drops every record, so the exchange cannot " +
          "start. Ask your partner for a corrected invitation.",
      );
    expect(notice.element().style.getPropertyValue("--alert-color")).toContain(
      "error",
    );
    await expect
      .element(page.getByRole("button", { name: "Start exchange" }))
      .toBeDisabled();
  });
});

describe("acceptor screen: run and completion", () => {
  // Consent, name, a fully-covered file, then Start exchange -- the columns
  // step's launch, which auto-starts the run. The run token has a future expiry
  // and a declared payload send. Returns once the captured lifecycle exists so
  // callers can drive its callbacks right away.
  async function reachRun(hash?: string, onReview?: () => Promise<void>) {
    window.location.hash = hash ?? (await encodeRunToken());
    app.render(createElement(WebAcceptorScreen));
    await expect
      .element(page.getByText("Invitation from County Health Department"))
      .toBeInTheDocument();
    await onReview?.();
    await userEvent.click(
      page.getByRole("button", { name: "Continue: consent & your file" }),
    );
    await consentAndName();
    const fileInput = document.querySelector('input[type="file"]');
    await userEvent.upload(
      page.elementLocator(fileInput as HTMLElement),
      csvFile("first_name,last_name\nAlice,Smith\n"),
    );
    await expect
      .element(page.getByText("cohort_intake.csv", { exact: true }))
      .toBeInTheDocument();
    await userEvent.click(
      page.getByRole("button", { name: "Accept and continue" }),
    );
    await expect
      .element(page.getByRole("heading", { name: "Confirm your columns" }))
      .toBeInTheDocument();
    await userEvent.click(page.getByRole("button", { name: "Start exchange" }));
    await vi.waitFor(() => expect(lifecycleCalls).toHaveLength(1));
  }

  test("launch auto-starts as the PSI initiator on the token's secret and expiry", async () => {
    await reachRun();

    // The run started as the initiator (the acceptor dials) the moment the launch
    // appeared -- no second press -- on the token's secret and expiry.
    expect(lifecycleCalls).toHaveLength(1);
    const call = lifecycleCall(0);
    expect(call.exchangeRole).toBe("initiator");
    expect(call.sharedSecret.length).toBeGreaterThan(0);
    expect(call.expires).toBeDefined();
    expect(call.signal.aborted).toBe(false);

    // The run column opens at "Exchange in progress" and its heading takes focus.
    await expect
      .element(page.getByRole("heading", { level: 1 }))
      .toMatchTextContent("Exchange in progress");
    await vi.waitFor(() => {
      expect(document.activeElement?.textContent).toBe("Exchange in progress");
    });
  });

  test("the timeline advances with the acceptor labels", async () => {
    await reachRun();
    const call = lifecycleCall(0);
    call.onStages(stagesFor(preparedWith("cascade", 2), "acceptor"));
    call.onStage("waiting for peer");

    // The acceptor's rail timeline opens at Connect, current while connecting,
    // and the waiting stage's label is the acceptor's, not the inviter's. Read
    // the label node (the class), since the history row repeats the text.
    const rail = () =>
      document.querySelector('nav[aria-label="Exchange progress"]') as Element;
    const currentStepLabel = () =>
      rail().querySelector('[aria-current="step"] .mantine-Stepper-stepLabel')
        ?.textContent;
    await vi.waitFor(() => {
      expect(document.querySelector(`.${styles.stageLabel}`)?.textContent).toBe(
        "Connecting to your partner",
      );
    });
    expect(currentStepLabel()).toBe("Connect");

    // A protocol stage flips Connect to done and Check settings to current.
    call.onStage("confirming protocol");
    await vi.waitFor(() => {
      expect(currentStepLabel()).toBe("Check settings");
    });

    // Per-key stages sit under Match records.
    call.onStage("stage 2 / 2");
    await vi.waitFor(() => {
      expect(document.querySelector(`.${styles.stageLabel}`)?.textContent).toBe(
        "Matching records (key 2 of 2)",
      );
    });
    expect(currentStepLabel()).toBe("Match records");
  });

  test("the resolved matching is readable before the run ends", async () => {
    // The acceptor's mirror of the inviting seat's pre-round statement: the pair
    // is readable while the exchange is still running, not only once it has
    // finished, and it is shown as plain run status rather than through the
    // warnings alert.
    const matching = {
      localDeduplicate: false,
      partnerDeduplicate: true,
      cardinality: "one-to-many" as const,
    };
    const sentence = describeResolvedMatching(matching) ?? "";
    expect(sentence).toContain("your partner turned it on");
    const paragraphsSaying = (text: string) =>
      Array.from(document.querySelectorAll("p")).filter(
        (el) => el.textContent === text,
      );

    await reachRun();
    const call = lifecycleCall(0);
    call.onStages(stagesFor(preparedWith("cascade", 2), "acceptor"));
    call.onStage("confirming protocol");
    call.onResolvedMatching!(matching);

    await expect
      .element(page.getByRole("heading", { level: 1 }))
      .toMatchTextContent("Exchange in progress");
    await vi.waitFor(() => expect(paragraphsSaying(sentence)).toHaveLength(1));
    expect(paragraphsSaying(sentence)[0].closest('[role="status"]')).toBeNull();
    expect(
      page.getByText("The exchange reported a warning").query(),
    ).toBeNull();

    call.onResult(
      {
        kind: "matched" as const,
        resultsUrl: URL.createObjectURL(new Blob(["a,b\n"])),
        matchedRecordCount: 12,
      },
      TEST_RUN_COMPLETION,
    );

    // The sentence leaves with the running screen: the completion panel does
    // not state it.
    await expect
      .element(page.getByRole("heading", { level: 1 }))
      .toMatchTextContent("Exchange complete");
    expect(paragraphsSaying(sentence)).toHaveLength(0);
    expect(
      page.getByText("The exchange reported a warning").query(),
    ).toBeNull();
  });

  test("completion offers downloads and fixes the past-tense ledger", async () => {
    await reachRun();
    const call = lifecycleCall(0);
    call.onStages(stagesFor(preparedWith("cascade", 2), "acceptor"));
    call.onStage("waiting for peer");
    call.onStage("confirming protocol");
    call.onResolvedMatching!({
      localDeduplicate: true,
      partnerDeduplicate: false,
      cardinality: "many-to-one",
    });
    call.onResult(
      {
        kind: "matched" as const,
        resultsUrl: URL.createObjectURL(new Blob(["a,b\n"])),
        matchedRecordCount: 1847,
        record: {
          recordUrl: URL.createObjectURL(new Blob(["{}"])),
          recordFileName: "alcove-record-2026-07-08T14-32.json",
          keysUrl: URL.createObjectURL(new Blob(["{}"])),
          keysFileName: "alcove-record-2026-07-08T14-32.keys.json",
        },
      },
      TEST_RUN_COMPLETION,
    );

    await expect
      .element(page.getByRole("heading", { level: 1 }))
      .toMatchTextContent("Exchange complete");
    await expect
      .element(page.getByText(/^Exchange complete.*1,847.*matched records/))
      .toBeInTheDocument();
    // The panel states no deduplicate pair, a deduplicating one included.
    expect(page.getByText(/Deduplication as agreed/).query()).toBeNull();
    await expect.element(page.getByText(/^Finished /)).toBeInTheDocument();
    // The heading says the run is complete, so its status is off the page.
    expect(document.querySelector(`.${styles.stageLabel}`)).toBeNull();

    // The three downloads with their caveats.
    const links = Array.from(
      document.querySelectorAll<HTMLAnchorElement>("a[download]"),
    );
    expect(links.map((link) => link.download)).toEqual([
      "results.csv",
      "alcove-record-2026-07-08T14-32.json",
      "alcove-record-2026-07-08T14-32.keys.json",
    ]);
    expect(links[2].getAttribute("aria-label")).toBe(
      "Download verification keys (keep private): " +
        "alcove-record-2026-07-08T14-32.keys.json",
    );

    // The timeline finishes whole (nothing current), and the ledger becomes
    // final: the tag names who it was agreed with, rows relabel past tense, and
    // the trust line changes.
    const rail = document.querySelector('nav[aria-label="Exchange progress"]');
    expect((rail as Element).querySelector('[aria-current="step"]')).toBeNull();
    const ledger = document.querySelector(
      'aside[aria-label="This exchange"]',
    ) as Element;
    // The Customize group left the ledger with the launch.
    expect(ledger.textContent).not.toContain("Customize");
    expect(ledger.textContent).toContain(
      "Agreed with County Health Department",
    );
    expect(ledger.textContent).toContain("You sent");
    expect(ledger.textContent).toContain("You received");
    expect(ledger.textContent).toContain("Results went to");
    expect(ledger.textContent).toContain(
      "1,847 matched rows + enrollment_date, program_code",
    );
    expect(ledger.textContent).toContain(
      "Data was encrypted locally in your browser before being sent to your partner.",
    );

    // The downloads exist only in this page and none was taken, so leaving
    // asks first.
    await expect
      .element(page.getByRole("button", { name: "Set up another exchange" }))
      .toHaveAttribute("aria-haspopup", "dialog");
  });

  test("at a narrow viewport the settled share bar keeps the You sent row", async () => {
    // The condensed "What you will share" bar selects rows by the producers'
    // shareBar markers, so the settled ledger's past-tense relabel ("You
    // sent") cannot drop the one row naming what was disclosed to the partner.
    await page.viewport(400, 800);
    try {
      await reachRun();
      const call = lifecycleCall(0);
      call.onStages(stagesFor(preparedWith("cascade", 2), "acceptor"));
      call.onStage("waiting for peer");
      call.onStage("confirming protocol");
      call.onResult(
        {
          kind: "matched" as const,
          resultsUrl: URL.createObjectURL(new Blob(["a,b\n"])),
          matchedRecordCount: 1847,
          record: {
            recordUrl: URL.createObjectURL(new Blob(["{}"])),
            recordFileName: "alcove-record-2026-07-08T14-32.json",
            keysUrl: URL.createObjectURL(new Blob(["{}"])),
            keysFileName: "alcove-record-2026-07-08T14-32.keys.json",
          },
        },
        TEST_RUN_COMPLETION,
      );
      await expect
        .element(page.getByRole("heading", { level: 1 }))
        .toMatchTextContent("Exchange complete");

      const shareToggle = page.getByRole("button", {
        name: "What you will share",
      });
      await expect.element(shareToggle).toBeInTheDocument();
      await shareToggle.click();
      await expect
        .element(shareToggle)
        .toHaveAttribute("aria-expanded", "true");

      // The settled condensed subset: what left, what arrived, what matched.
      const shareBar = document.querySelector(`.${styles.shareBar}`) as Element;
      const rows = Array.from(
        shareBar.querySelectorAll(`.${styles.ledgerRow}`),
      ).map(
        (row) =>
          row.querySelector("dt")?.childNodes[0].childNodes[0].textContent,
      );
      expect(rows).toEqual(["You sent", "You received", "Matched on"]);
      const sentRow = Array.from(
        shareBar.querySelectorAll(`.${styles.ledgerRow}`),
      ).find((row) => row.querySelector("dt")?.textContent === "You sent");
      // This run disclosed no extra columns, and the row says so rather than
      // disappearing: the partner received the matched results, so it got this
      // party's row numbers for matched records.
      expect(sentRow?.querySelector("dd")?.textContent).toBe(
        "Matched row numbers only",
      );
    } finally {
      await page.viewport(1280, 800);
    }
  });

  test("the settled ledger's You sent names the launched disclosed column", async () => {
    // The full flow with an extra unrecognized `comment` column against a run token
    // whose terms request no payload from the acceptor. The operator marks the
    // column to send, so the settled "You sent" row must name it -- the completion
    // footer says the partner's results show the columns this party sent, so a
    // ledger that hid this column would make that statement false.
    window.location.hash = await encodeRunToken();
    app.render(createElement(WebAcceptorScreen));
    await expect
      .element(page.getByText("Invitation from County Health Department"))
      .toBeInTheDocument();
    await userEvent.click(
      page.getByRole("button", { name: "Continue: consent & your file" }),
    );
    await consentAndName();
    const fileInput = document.querySelector('input[type="file"]');
    await userEvent.upload(
      page.elementLocator(fileInput as HTMLElement),
      csvFile("first_name,last_name,comment\nAlice,Smith,ok\n"),
    );
    await expect
      .element(page.getByText("cohort_intake.csv", { exact: true }))
      .toBeInTheDocument();
    await userEvent.click(
      page.getByRole("button", { name: "Accept and continue" }),
    );
    await expect
      .element(page.getByRole("heading", { name: "Confirm your columns" }))
      .toBeInTheDocument();
    await markSent("comment");
    await userEvent.click(page.getByRole("button", { name: "Start exchange" }));
    await vi.waitFor(() => expect(lifecycleCalls).toHaveLength(1));

    lifecycleCall(0).onResult(
      {
        kind: "matched" as const,
        resultsUrl: URL.createObjectURL(new Blob(["a,b\n"])),
        matchedRecordCount: 12,
        record: {
          recordUrl: URL.createObjectURL(new Blob(["{}"])),
          recordFileName: "alcove-record.json",
          keysUrl: URL.createObjectURL(new Blob(["{}"])),
          keysFileName: "alcove-record.keys.json",
        },
      },
      TEST_RUN_COMPLETION,
    );

    await expect
      .element(page.getByRole("heading", { level: 1 }))
      .toMatchTextContent("Exchange complete");
    const ledger = document.querySelector(
      'aside[aria-label="This exchange"]',
    ) as Element;
    const sentRow = Array.from(ledger.querySelectorAll("div")).find(
      (row) => row.querySelector("dt")?.textContent === "You sent",
    );
    expect(sentRow).toBeDefined();
    expect(sentRow?.querySelector("dd")?.textContent).toContain(
      "Matched row numbers + ",
    );
    expect(sentRow?.querySelector("dd")?.textContent).toContain("comment");
    expect(ledger.textContent).toContain(
      "Your partner's results show only the records you have in common and " +
        "the columns you sent for them.",
    );
  });

  test("a run that matched nothing says so, and what to check", async () => {
    await reachRun();
    const call = lifecycleCall(0);
    call.onStage("waiting for peer");
    call.onResult(
      {
        kind: "matched" as const,
        resultsUrl: URL.createObjectURL(new Blob(["a,b\n"])),
        matchedRecordCount: 0,
      },
      TEST_RUN_COMPLETION,
    );

    await expect
      .element(page.getByRole("heading", { level: 1 }))
      .toMatchTextContent("Exchange complete - no records matched");
    await expect
      .element(page.getByText(NO_MATCH_ADVICE, { exact: true }))
      .toBeVisible();
  });

  test("a withheld result states the caveat and offers only the record downloads", async () => {
    await reachRun();
    const call = lifecycleCall(0);
    call.onStage("waiting for peer");
    call.onResult(
      {
        kind: "withheld" as const,
        record: {
          recordUrl: URL.createObjectURL(new Blob(["{}"])),
          recordFileName: "alcove-record-x.json",
          keysUrl: URL.createObjectURL(new Blob(["{}"])),
          keysFileName: "alcove-record-x.keys.json",
        },
      },
      TEST_RUN_COMPLETION,
    );

    await expect
      .element(page.getByRole("heading", { level: 1 }))
      .toMatchTextContent("Exchange complete");
    await expect
      .element(
        page.getByText(
          "Your records contributed to the match. By the agreed terms, you " +
            "receive no result table.",
        ),
      )
      .toBeInTheDocument();
    const links = Array.from(
      document.querySelectorAll<HTMLAnchorElement>("a[download]"),
    ).map((link) => link.textContent);
    expect(links).toEqual([
      "alcove-record-x.json",
      "alcove-record-x.keys.json",
    ]);
    // The settled receive row reports the withheld caveat.
    expect(
      document.querySelector('aside[aria-label="This exchange"]')?.textContent,
    ).toContain("No result table - withheld by the agreed terms");
  });

  test("a count-only result states its count, not the withheld copy", async () => {
    await reachRun();
    const call = lifecycleCall(0);
    call.onStage("waiting for peer");
    call.onResult(
      {
        kind: "counted" as const,
        intersectionCount: 1847,
        countReportedByPartner: false,
        record: {
          recordUrl: URL.createObjectURL(new Blob(["{}"])),
          recordFileName: "alcove-record-x.json",
          keysUrl: URL.createObjectURL(new Blob(["{}"])),
          keysFileName: "alcove-record-x.keys.json",
        },
      },
      TEST_RUN_COMPLETION,
    );

    // The count is the run's whole result, stated once in the inset; the
    // headline names the mode rather than repeating the figure.
    await expect
      .element(page.getByText("Count only", { exact: true }))
      .toBeInTheDocument();
    // Scoped to the inset: the settled ledger states the same count in its own
    // words, so a bare figure match resolves to both.
    await expect
      .element(page.getByText(/^1,847\s+records in common$/))
      .toBeInTheDocument();
    await expect
      .element(page.getByRole("heading", { level: 1 }))
      .toMatchTextContent("Exchange complete - count only");
    // Not the withheld helper's outcome: this party received exactly what its
    // terms promised.
    expect(document.body.textContent).not.toContain(
      "Your records contributed to the match",
    );
    // And the count it computed itself has no partner caveat, in the inset or
    // in the ledger's condensed restatement of it.
    expect(document.body.textContent).not.toContain(
      "Alcove does not check a count it is sent",
    );
    const links = Array.from(
      document.querySelectorAll<HTMLAnchorElement>("a[download]"),
    ).map((link) => link.textContent);
    expect(links).toEqual([
      "alcove-record-x.json",
      "alcove-record-x.keys.json",
    ]);
    const ledger = document.querySelector(
      'aside[aria-label="This exchange"]',
    )?.textContent;
    expect(ledger).toContain(
      "1,847 records in common - the size of the overlap only",
    );
    expect(ledger).not.toContain("reported by your partner");
  });

  test("a count the partner reported has the trust caveat", async () => {
    // The sender seat's number arrived over the partner's count-report leg and is
    // checked against no round of this party's own, so the reminder lands where
    // the number is read rather than only at consent time.
    await reachRun();
    const call = lifecycleCall(0);
    call.onStage("waiting for peer");
    call.onResult(
      {
        kind: "counted" as const,
        intersectionCount: 1847,
        countReportedByPartner: true,
      },
      TEST_RUN_COMPLETION,
    );

    await expect
      .element(page.getByText(/^1,847\s+records in common$/))
      .toBeInTheDocument();
    await expect
      .element(
        page.getByText(
          "Your partner ran the match and sent you this number. Alcove does " +
            "not check a count it is sent against a run of its own, so the " +
            "figure is your partner's word for it.",
        ),
      )
      .toBeInTheDocument();
    // The ledger restates the count in its own words, so it has the row-sized
    // form of the same fact.
    expect(
      document.querySelector('aside[aria-label="This exchange"]')?.textContent,
    ).toContain(
      "1,847 records in common - the size of the overlap only, no matched " +
        "rows and no shared columns; reported by your partner",
    );
  });

  test("a retryable exchange failure offers Try again on the same invitation", async () => {
    expectConsole("error", "Error: transport");
    await reachRun();
    lifecycleCall(0).onStage("waiting for peer");
    lifecycleCall(0).onError({
      category: "exchange",
      error: new Error("transport"),
    });

    // The alert takes focus and states the failure.
    await expect
      .element(page.getByRole("heading", { name: "Exchange stopped" }))
      .toBeInTheDocument();
    await vi.waitFor(() => {
      expect(
        (document.activeElement as HTMLElement | null)?.textContent,
      ).toContain("The exchange stopped before it finished");
    });

    await page.getByRole("button", { name: "Try again" }).click();
    await vi.waitFor(() => expect(lifecycleCalls).toHaveLength(2));
    expect(lifecycleCall(1).sharedSecret).toBe(lifecycleCall(0).sharedSecret);
    expect(page.getByText("Exchange stopped").query()).toBeNull();
  });

  test("an exchange failure past expiry swaps Try again for start-over", async () => {
    expectConsole("error", "Error: transport");
    await reachRun();
    lifecycleCall(0).onStage("waiting for peer");

    // Jump past the token's 1-hour expiry (Date only: timers stay real so React
    // scheduling and vi.waitFor's polling keep working), then land a failure that
    // would otherwise be retryable.
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(Date.now() + 2 * 3600 * 1000);
      lifecycleCall(0).onError({
        category: "exchange",
        error: new Error("transport"),
      });

      await vi.waitFor(() => {
        expect(
          Array.from(document.querySelectorAll("a")).some(
            (anchor) =>
              anchor.textContent === "Start over with a fresh invitation",
          ),
        ).toBe(true);
      });
      // The fresh-start recovery is a quick-path link (the acceptor cannot mint).
      const link = Array.from(document.querySelectorAll("a")).find(
        (anchor) => anchor.textContent === "Start over with a fresh invitation",
      );
      expect(link?.getAttribute("href")).toBe("/quick");
      expect(
        Array.from(document.querySelectorAll("button")).some(
          (button) => button.textContent === "Try again",
        ),
      ).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  test("an exchange failure on an invitation with no expiry offers start-over, not Try again", async () => {
    expectConsole("error", "Error: transport");
    await reachRun(
      await encodeInvitation({
        version: "1",
        linkageTerms: acceptorTerms,
        sharedSecret: generateSharedSecret(),
        connectionEndpoint: {
          channel: "webrtc",
          host: "127.0.0.1",
          port: 3000,
          path: "/api/",
        },
      }),
    );
    expect(lifecycleCall(0).expires).toBeUndefined();
    lifecycleCall(0).onStage("waiting for peer");
    lifecycleCall(0).onError({
      category: "exchange",
      error: new Error("transport"),
    });

    await vi.waitFor(() => {
      expect(
        Array.from(document.querySelectorAll("a")).some(
          (anchor) =>
            anchor.textContent === "Start over with a fresh invitation",
        ),
      ).toBe(true);
    });
    expect(page.getByRole("button", { name: "Try again" }).query()).toBeNull();
  });

  test("a security failure forbids retry and links to a fresh invitation", async () => {
    expectConsole("error", "Error: kex failed");
    await reachRun();
    lifecycleCall(0).onStage("waiting for peer");
    lifecycleCall(0).onError({
      category: "security",
      error: new Error("kex failed"),
    });

    await expect
      .element(page.getByText("Could not verify your partner"))
      .toBeInTheDocument();
    await expect
      .element(page.getByText("Do not retry", { exact: false }))
      .toBeInTheDocument();
    expect(page.getByRole("button", { name: "Try again" }).query()).toBeNull();
    // The acceptor cannot mint, so the only recovery is a link to the quick path.
    const link = Array.from(document.querySelectorAll("a")).find(
      (anchor) => anchor.textContent === "Start over with a fresh invitation",
    );
    expect(link?.getAttribute("href")).toBe("/quick");
  });

  test("a failure with no retry forgets the tab's kept invitation", async () => {
    expectConsole("error", "Error: kex failed");
    await reachRun();
    const kept = () =>
      window.sessionStorage.getItem(ACCEPTED_INVITATION_STORAGE_KEY);
    expect(kept()).not.toBeNull();
    lifecycleCall(0).onStage("waiting for peer");
    lifecycleCall(0).onError({
      category: "security",
      error: new Error("kex failed"),
    });

    await expect
      .element(page.getByText("Could not verify your partner"))
      .toBeInTheDocument();
    expect(kept()).toBeNull();
  });

  test("a retryable failure keeps the tab's invitation for a reload", async () => {
    expectConsole("error", "Error: transport");
    await reachRun();
    lifecycleCall(0).onStage("waiting for peer");
    lifecycleCall(0).onError({
      category: "exchange",
      error: new Error("transport"),
    });

    await expect
      .element(page.getByRole("button", { name: "Try again" }))
      .toBeInTheDocument();
    expect(
      window.sessionStorage.getItem(ACCEPTED_INVITATION_STORAGE_KEY),
    ).not.toBeNull();
  });

  test("an expired-invitation security failure names itself, not the partner", async () => {
    expectConsole(
      "error",
      "Error: shared secret expired at 2026-07-08T19:32:00.000Z; obtain a new invitation",
    );
    await reachRun();
    lifecycleCall(0).onStage("waiting for peer");
    lifecycleCall(0).onError({
      category: "security",
      error: markStatesItsOwnNextStep(
        new Error(
          "shared secret expired at 2026-07-08T19:32:00.000Z; obtain a new invitation",
        ),
      ),
    });

    await expect
      .element(page.getByText("This invitation can no longer be used"))
      .toBeInTheDocument();
    await expect
      .element(
        page.getByText("expired at 2026-07-08T19:32:00.000Z", { exact: false }),
      )
      .toBeInTheDocument();
    expect(page.getByRole("button", { name: "Try again" }).query()).toBeNull();
    const link = Array.from(document.querySelectorAll("a")).find(
      (anchor) => anchor.textContent === "Start over with a fresh invitation",
    );
    expect(link?.getAttribute("href")).toBe("/quick");
  });

  test("a config failure shows its message and returns to the columns step", async () => {
    expectConsole(
      "error",
      "Error: standardization output name contradicts the terms",
    );
    await reachRun();
    lifecycleCall(0).onError({
      category: "config",
      error: new Error("standardization output name contradicts the terms"),
    });

    // The prepare-time fault names only local config, so the message is
    // shown, and the recovery returns to Confirm your columns with state
    // intact (the acceptor fixes its own settings there).
    await expect
      .element(page.getByText("Could not prepare the exchange"))
      .toBeInTheDocument();
    await expect
      .element(
        page.getByText("standardization output name contradicts the terms"),
      )
      .toBeInTheDocument();
    expect(page.getByRole("button", { name: "Try again" }).query()).toBeNull();
    await page.getByRole("button", { name: "Back to your columns" }).click();
    await expect
      .element(page.getByRole("heading", { name: "Confirm your columns" }))
      .toBeInTheDocument();
  });

  // A failure no column change resolves: the alert takes focus, offers the
  // fresh-invitation link as its only recovery, and neither a retry nor a
  // return to the columns step.
  async function expectFreshInvitationOnly(title: string) {
    await expect
      .element(page.getByText(title, { exact: true }))
      .toBeInTheDocument();
    await vi.waitFor(() => {
      expect(
        (document.activeElement as HTMLElement | null)?.textContent,
      ).toContain(title);
    });
    const link = Array.from(document.querySelectorAll("a")).find(
      (anchor) => anchor.textContent === "Start over with a fresh invitation",
    );
    expect(link?.getAttribute("href")).toBe("/quick");
    expect(page.getByRole("button", { name: "Try again" }).query()).toBeNull();
    expect(
      page.getByRole("button", { name: "Back to your columns" }).query(),
    ).toBeNull();
  }

  test("a partner's refusal to send its set offers start-over, not the columns step", async () => {
    expectConsole("error", /^PeerAbortError: /);
    await reachRun();
    lifecycleCall(0).onStage("waiting for peer");
    lifecycleCall(0).onError({
      category: "exchange",
      error: new PeerAbortError(undefined, PSI_SET_REFUSED_ABORT_REASON),
    });

    await expectFreshInvitationOnly(PARTNER_REFUSED_SET_TITLE);
  });

  test.each([
    {
      label: "a partner that signs, refusing an unsigned exchange",
      reason: PARTNER_CERTIFICATE_ABSENT_ABORT_REASON,
      title: "Your partner signs receipts",
      message:
        "The exchange stopped because your partner signs receipts and this " +
        "exchange does not. To sign too, ask your partner for a new " +
        "invitation, choose Start over with a fresh invitation, and turn on " +
        "'Sign a receipt' under 'Signed receipt' when you accept it. Or ask " +
        "your partner to stop signing receipts for this exchange, then ask " +
        "your partner for a new invitation and choose Start over with a " +
        "fresh invitation to accept it.",
    },
    {
      label: "a partner holding another fingerprint for this side",
      reason: PARTNER_CERTIFICATE_DIVERGENT_ABORT_REASON,
      title: "Your partner has a different fingerprint for you",
      message:
        "The exchange stopped because your partner has a different signing " +
        "fingerprint on file for you. If this browser holds the key " +
        "they have on file, ask your partner for a new invitation, choose " +
        "Start over with a fresh invitation, and choose it under 'Sign as' " +
        "when you accept it. If it does not, ask your partner to check your " +
        "fingerprint with you ('Copy fingerprint' under 'Signing " +
        "keys' on the home page) and to trust it on their side, then " +
        "ask your partner for a new invitation and choose Start over with a " +
        "fresh invitation to accept it.",
    },
  ])(
    "$label: its own copy, a fresh invitation, no retry",
    async ({ reason, title, message }) => {
      expectConsole("error", /^PeerAbortError: /);
      await reachRun();
      lifecycleCall(0).onStage("waiting for peer");
      lifecycleCall(0).onError({
        category: "exchange",
        error: new PeerAbortError(undefined, reason),
      });

      await expectFreshInvitationOnly(title);
      await expect.element(page.getByText(message)).toBeInTheDocument();
    },
  );

  test("a partner that could not save the new secret: nothing changed here, ask for a new invitation, no retry", async () => {
    expectConsole("error", /^PartnerSecretNotSavedError: /);
    await reachRun();
    lifecycleCall(0).onStage("waiting for peer");
    lifecycleCall(0).onError({
      category: "config",
      error: new PartnerSecretNotSavedError({
        cause: new PeerAbortError(
          undefined,
          NEXT_SECRET_STORE_FAILED_ABORT_REASON,
        ),
        keptNextSecret: false,
      }),
    });

    await expectFreshInvitationOnly(PARTNER_SECRET_NOT_SAVED_TITLE);
    await expect
      .element(
        page.getByText(
          "Your partner could not save the new secret, so the exchange " +
            "stopped. Nothing changed on this side. Ask your partner for a " +
            "new invitation, then choose Start over with a fresh invitation " +
            "to accept it.",
        ),
      )
      .toBeInTheDocument();
  });

  test("a partner's abort over this browser's ceiling offers start-over, not the columns step", async () => {
    expectConsole("error", /^PeerAbortError: /);
    await reachRun();
    lifecycleCall(0).onStage("waiting for peer");
    lifecycleCall(0).onError({
      category: "exchange",
      error: new PeerAbortError(undefined, PSI_SET_TOO_LARGE_ABORT_REASON),
    });

    await expectFreshInvitationOnly(PARTNER_SET_TOO_LARGE_TITLE);
  });

  test("a set of its own too large to send offers start-over, not the columns step", async () => {
    expectConsole("error", "RoundSetLimitError: too many values");
    await reachRun();
    lifecycleCall(0).onError({
      category: "config",
      error: new RoundSetLimitError("too many values", "over-partner-ceiling"),
    });

    await expectFreshInvitationOnly(
      "Your file is too large for your partner to receive",
    );
  });

  test("Back after a back-to-columns recovery lands on columns, not the dead run surface", async () => {
    expectConsole(
      "error",
      "Error: standardization output name contradicts the terms",
    );
    // Reaching the run pushes a `launched` history entry; the config-failure
    // recovery then clears the launch that entry's work column reads and pushes
    // a fresh columns entry. The `launched` entry is now backed by nothing --
    // pressing Back must not restore a bogus in-progress surface for a run
    // that is not running.
    await reachRun();
    lifecycleCall(0).onError({
      category: "config",
      error: new Error("standardization output name contradicts the terms"),
    });
    await page.getByRole("button", { name: "Back to your columns" }).click();
    await expect
      .element(page.getByRole("heading", { name: "Confirm your columns" }))
      .toBeInTheDocument();

    // Back lands on the clamped columns step, and the dead entry's marker was
    // rewritten to columns (it read `launched` when Back arrived on it).
    window.history.back();
    await vi.waitFor(() => {
      expect(
        (window.history.state as Record<string, unknown>)[STEP_STATE_KEY],
      ).toBe("columns");
    });
    await expect
      .element(page.getByRole("heading", { name: "Confirm your columns" }))
      .toBeInTheDocument();
    expect(
      page.getByRole("heading", { name: "Exchange in progress" }).query(),
    ).toBeNull();

    // Forward then Back does not resurrect the dead entry either. Both entries
    // now have the same columns marker, so each move is awaited on its own
    // popstate rather than a state change.
    const nextPopState = () =>
      new Promise<void>((resolve) => {
        window.addEventListener("popstate", () => resolve(), { once: true });
      });
    let landed = nextPopState();
    window.history.forward();
    await landed;
    await expect
      .element(page.getByRole("heading", { name: "Confirm your columns" }))
      .toBeInTheDocument();
    landed = nextPopState();
    window.history.back();
    await landed;
    await expect
      .element(page.getByRole("heading", { name: "Confirm your columns" }))
      .toBeInTheDocument();
    expect(
      page.getByRole("heading", { name: "Exchange in progress" }).query(),
    ).toBeNull();
    // The discarded launch never restarted the run.
    expect(lifecycleCalls).toHaveLength(1);
  });

  test("an output failure offers no re-run, only a fresh setup", async () => {
    expectConsole("error", "Error: blob quota exceeded");
    await reachRun();
    lifecycleCall(0).onStage("waiting for peer");
    lifecycleCall(0).onStage("confirming protocol");
    lifecycleCall(0).onError({
      category: "output",
      error: new Error("blob quota exceeded"),
    });

    // The exchange already succeeded, so the alert must not invite running it
    // again: no Try again, no start-over link -- only the way out to a new
    // exchange.
    await expect
      .element(page.getByText("Results unavailable"))
      .toBeInTheDocument();
    // The build that failed is this browser's own, so its account finishes the
    // do-not-repeat sentences rather than standing under a label attributing it
    // to the exchange.
    await expect
      .element(page.getByText(/a local write failed: blob quota exceeded/))
      .toBeInTheDocument();
    expect(page.getByRole("button", { name: "Try again" }).query()).toBeNull();
    expect(
      Array.from(document.querySelectorAll("a")).some(
        (anchor) => anchor.textContent === "Start over with a fresh invitation",
      ),
    ).toBe(false);
    const another = Array.from(document.querySelectorAll("a")).find(
      (anchor) => anchor.textContent === "Set up another exchange",
    );
    expect(another?.getAttribute("href")).toBe("/quick");
  });

  test("a finished run whose partner data could not be used says so, and offers no re-run", async () => {
    expectConsole(
      "error",
      "PartnerProtocolRefusalError: partner payload is missing rows",
    );
    await reachRun();
    lifecycleCall(0).onError({
      category: "output",
      error: new PartnerProtocolRefusalError("partner payload is missing rows"),
    });

    await expect
      .element(page.getByText("Your partner's data could not be used").first())
      .toBeInTheDocument();
    await expect
      .element(page.getByText(/Do not run this exchange again until/))
      .toBeInTheDocument();
    await expect
      .element(page.getByText("partner payload is missing rows"))
      .toBeInTheDocument();
    expect(page.getByText(/a local write failed/).query()).toBeNull();
    expect(page.getByRole("button", { name: "Try again" }).query()).toBeNull();
  });

  test("a partially-covered file never reaches the run at all", async () => {
    // A partially-covered file never reaches a run: the launch gate refuses it at
    // this seat, so nothing starts and there is no run surface to warn on.
    window.location.hash = await encodeRunToken();
    app.render(createElement(WebAcceptorScreen));
    await expect
      .element(page.getByText("Invitation from County Health Department"))
      .toBeInTheDocument();
    await userEvent.click(
      page.getByRole("button", { name: "Continue: consent & your file" }),
    );
    await consentAndName();
    const fileInput = document.querySelector('input[type="file"]');
    await userEvent.upload(
      page.elementLocator(fileInput as HTMLElement),
      csvFile("first_name,notes\nAlice,vip\n"),
    );
    await expect
      .element(page.getByText("cohort_intake.csv", { exact: true }))
      .toBeInTheDocument();
    await userEvent.click(
      page.getByRole("button", { name: "Accept and continue" }),
    );
    await expect
      .element(page.getByText("1 of 2 keys can match"))
      .toBeInTheDocument();
    await expect
      .element(page.getByRole("button", { name: "Start exchange" }))
      .toBeDisabled();
    expect(lifecycleCalls).toHaveLength(0);
  });

  test("a run parks the WebSocket relay its Connection settings name, as acceptor, beside the WebRTC dial", async () => {
    parkedRelays.length = 0;
    try {
      await reachRun(undefined, () =>
        setOwnRelay({ websocket: "wss://wsrelay.example.org/relay" }),
      );
      await lifecycleCall(0)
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
      expect(vi.mocked(dialAsAcceptor)).toHaveBeenCalledTimes(1);
      expect(parkedRelays).toEqual([
        {
          options: expect.objectContaining({
            url: "wss://wsrelay.example.org/relay",
            role: "acceptor",
          }) as unknown,
          closed: true,
        },
      ]);
    } finally {
      vi.mocked(dialAsAcceptor).mockReset();
    }
  });
});

describe("WebAcceptorScreen: the matched-on list shows the inviter's key names and their fields", () => {
  test("each key is one entry of its own, and a long name is cut short before its fields", async () => {
    const imitation = `SSN ${"-".repeat(120)} 2. Results go to You only`;
    window.location.hash = await encodeAcceptToken({
      linkageTerms: {
        ...acceptorTerms,
        linkageKeys: [
          { ...acceptorTerms.linkageKeys[0], name: imitation },
          ...acceptorTerms.linkageKeys.slice(1),
        ],
      },
    });
    app.render(createElement(WebAcceptorScreen));
    await expect
      .element(page.getByText("Invitation from County Health Department"))
      .toBeInTheDocument();

    const row = Array.from(
      document.querySelectorAll(`.${styles.ledgerRow}`),
    ).find((candidate) =>
      candidate.querySelector("dt")?.textContent.startsWith("Matched on"),
    );
    // The list opens from the panel on the first step, ahead of consent.
    const count = page.getByRole("button", {
      name: `${acceptorTerms.linkageKeys.length} matching keys`,
      exact: true,
    });
    await expect.element(count).toHaveAttribute("aria-expanded", "false");
    await count.click();
    await expect.element(page.getByText('2. "last" (last name)')).toBeVisible();
    const entries = Array.from(row?.querySelectorAll("dd li") ?? []).map(
      (entry) => entry.textContent,
    );
    expect(entries).toHaveLength(acceptorTerms.linkageKeys.length);
    expect(entries[0]).toMatch(/^1\. "SSN -/);
    expect(entries[0]).not.toContain("Results go to");
    expect(entries[0]).toMatch(/\.\.\.\[truncated\]" \(first name\)$/);
    expect(entries.slice(1)).toEqual(['2. "last" (last name)']);
  });
});

/** The disclosure holding the terms this party authors beside the invitation's. */
const OTHER_DETAILS = "Other details";

describe("WebAcceptorScreen: this party's own deduplicate", () => {
  // The terms-review step, where this party's own side is authored beside what
  // the invitation declares for the inviting party's.
  async function reachReview(linkageTerms: LinkageTerms) {
    window.location.hash = await encodeAcceptToken({ linkageTerms });
    app.render(createElement(WebAcceptorScreen));
    await expect
      .element(page.getByText("Invitation from County Health Department"))
      .toBeInTheDocument();
    await openDisclosure(OTHER_DETAILS);
  }

  const ownSide = () =>
    page.getByRole("checkbox", {
      name: "Let several of my records match one of my partner's",
    });

  // The pair sentence the library resolves for this fixture's output shape,
  // where both parties are entitled to the result.
  const pairSentence = (inviter: boolean, acceptor: boolean): string =>
    describeDeduplicatePair({
      inviterDeduplicate: inviter,
      acceptorDeduplicate: acceptor,
      inviterReceivesResult: true,
    });

  test("states the pair the operator's selection makes with the invitation's", async () => {
    await reachReview({ ...acceptorTerms, deduplicate: true });
    await expect
      .element(page.getByText(pairSentence(true, false)))
      .toBeInTheDocument();
    await userEvent.click(ownSide());
    await expect
      .element(page.getByText(pairSentence(true, true)))
      .toBeInTheDocument();
  });

  // Both shipped strategies pair the both-sided cardinality, so the seat takes
  // the value rather than holding Continue on it, and nothing states a refusal
  // beside the control. The seat reads the run's own boundary, so a strategy
  // pairing none would stop here with no second edit.
  for (const linkageStrategy of ["cascade", "single-pass"] as const)
    test(`the both-sided pair continues under ${linkageStrategy}`, async () => {
      await reachReview({
        ...acceptorTerms,
        linkageStrategy,
        deduplicate: true,
      });
      const proceed = page.getByRole("button", {
        name: "Continue: consent & your file",
      });
      await expect.element(proceed).toBeEnabled();
      expect(app.container.textContent).not.toContain(
        CONSENT_FACTS.acceptorDeduplicateRefused.note,
      );
      await userEvent.click(ownSide());
      await expect.element(proceed).toBeEnabled();
      expect(app.container.textContent).not.toContain(
        "These two settings cannot run together",
      );
    });

  test("states what the both-sided pair does with a key that splits its value", async () => {
    // The combination the cascade runs and this seat can reach: an invitation
    // declaring duplicate matching over a key that splits one value into
    // several candidates. Both halves of what it pairs are on screen before the
    // accept -- the candidate pairing under both settings, and the grouping of
    // records no key links -- so the operator sets its own side against them.
    await reachReview({
      ...acceptorTerms,
      deduplicate: true,
      linkageKeys: [
        {
          name: "first",
          elements: [
            {
              field: "firstName",
              transform: [{ function: "split_on", params: { delimiter: " " } }],
            },
          ],
        },
        acceptorTerms.linkageKeys[1],
      ],
    });
    expect(app.container.textContent).toContain(
      CONSENT_FACTS.fanOutCandidates.note,
    );
    expect(app.container.textContent).toContain(
      CONSENT_FACTS.candidateSetChainsGrouping.note,
    );
    await userEvent.click(ownSide());
    await expect
      .element(page.getByText(pairSentence(true, true)))
      .toBeInTheDocument();
  });

  test("states the same grouping for a key with a fuzzy comparison", async () => {
    // The shipped default keys declare fuzzy dates, so a screen reading the
    // fan-out register alone -- the split half of the candidate set -- would
    // state nothing about the grouping on such a key. On screen while this
    // party's own control still stands at the closed default, the sentence
    // stating the pair conditionally, so the operator sets that value against
    // it rather than after it.
    await reachReview({
      ...acceptorTerms,
      deduplicate: true,
      linkageKeys: [FUZZY_NAME_KEY],
    });
    expect(app.container.textContent).not.toContain(
      CONSENT_FACTS.fanOutCandidates.note,
    );
    expect(app.container.textContent).toContain(
      CONSENT_FACTS.candidateSetChainsGrouping.note,
    );
  });

  test("says nothing of that grouping where this party receives no result", async () => {
    // The fuzzy key and the declared duplicate matching of the case above,
    // with the invitation keeping the result: this party mirrors to no
    // entitlement, so the accept takes no duplicate matching from it and the
    // seat offers none. The pair the sentence rests on is one nothing here can
    // complete, so stating the grouping would state a disclosure this exchange
    // cannot make.
    await reachReview({
      ...acceptorTerms,
      deduplicate: true,
      output: { expectsOutput: true, shareWithPartner: false },
      linkageKeys: [FUZZY_NAME_KEY],
    });
    expect(ownSide().query()).toBeNull();
    expect(app.container.textContent).not.toContain(
      CONSENT_FACTS.candidateSetChainsGrouping.note,
    );
  });

  test("says nothing of that grouping where the keys expand no value", async () => {
    // The grouping follows the candidate set: a deduplicating invitation over
    // plain keys pairs records that share a matched value and nothing else, so
    // the sentence would state a grouping this run does not make.
    await reachReview({ ...acceptorTerms, deduplicate: true });
    expect(app.container.textContent).not.toContain(
      CONSENT_FACTS.candidateSetChainsGrouping.note,
    );
  });

  test("says nothing of that grouping for a key matched in either order", async () => {
    // Both parties sort a swapped pair into one value per record, so the key
    // declares no candidate set for the grouping to follow.
    await reachReview({
      ...acceptorTerms,
      deduplicate: true,
      linkageKeys: [
        {
          name: "name",
          elements: [{ field: "firstName" }, { field: "lastName" }],
          swap: ["firstName", "lastName"],
        },
      ],
    });
    expect(app.container.textContent).not.toContain(
      CONSENT_FACTS.candidateSetChainsGrouping.note,
    );
  });

  test("offers no control where this party receives no result", async () => {
    // A sole-receiver invitation mirrors this party to expectsOutput false, and
    // the schema takes no deduplicate from a party that receives no result --
    // so the seat offers no control rather than one whose value the accept
    // would refuse, and the accept goes on under the closed default.
    await reachReview({
      ...acceptorTerms,
      output: { expectsOutput: true, shareWithPartner: false },
    });
    expect(ownSide().query()).toBeNull();
    await expect
      .element(
        page.getByRole("button", { name: "Continue: consent & your file" }),
      )
      .toBeEnabled();
  });

  test("offers no control on a count-only invitation, whose shape admits none", async () => {
    // A psi-c invitation that shares the result satisfies the output rule, but
    // the count-only shape takes no deduplicate from either party: a control
    // here would be one whose only admissible value is the one it starts at,
    // and ticking it would meet a refusal whose remedy (change the algorithm)
    // is not this operator's to take.
    await reachReview({
      ...acceptorTerms,
      algorithm: "psi-c",
      linkageKeys: [acceptorTerms.linkageKeys[0]],
    });
    expect(ownSide().query()).toBeNull();
    await expect
      .element(
        page.getByRole("button", { name: "Continue: consent & your file" }),
      )
      .toBeEnabled();
  });

  // The consent gate, from the review step through to the confirm-columns step
  // that holds the launch.
  async function acceptThroughToColumns() {
    await userEvent.click(
      page.getByRole("button", { name: "Continue: consent & your file" }),
    );
    await consentAndName();
    const fileInput = document.querySelector('input[type="file"]');
    await userEvent.upload(
      page.elementLocator(fileInput as HTMLElement),
      csvFile("first_name,last_name\nAlice,Smith\n"),
    );
    await expect
      .element(page.getByText("cohort_intake.csv", { exact: true }))
      .toBeInTheDocument();
    await userEvent.click(
      page.getByRole("button", { name: "Accept and continue" }),
    );
    await expect
      .element(page.getByRole("heading", { name: "Confirm your columns" }))
      .toBeInTheDocument();
  }

  // Back from the confirm-columns step to the control on the terms step, and
  // forward again, the way browser history moves between them.
  async function backToTermsControl() {
    window.history.back();
    await expect
      .element(page.getByRole("heading", { level: 1 }))
      .toMatchTextContent("Consent & your file");
    window.history.back();
    await openDisclosure(OTHER_DETAILS);
    await expect.element(ownSide()).toBeInTheDocument();
  }

  async function forwardToColumns() {
    window.history.forward();
    await expect
      .element(page.getByRole("heading", { level: 1 }))
      .toMatchTextContent("Consent & your file");
    window.history.forward();
    await expect
      .element(page.getByRole("heading", { name: "Confirm your columns" }))
      .toBeInTheDocument();
  }

  // About 30 browser-driver calls one after another, with eight history moves
  // and three disclosures opened, so the test's time grows with CPU load: five
  // full browser runs at a mean load average of 35 to 40 on 10 cores took 3.7
  // to 26.3 s, past vitest's 15 s browser default. 39.4 s is a 1.5x margin
  // over 26.3.
  test("a value moved after consent holds the launch until the two agree", async () => {
    // The run presents the value the consent gate committed, so a control moved
    // after that gate -- reached by a browser Back, and returned from by a
    // Forward that steps around the gate -- launches nothing until the operator
    // accepts again or restores what they accepted.
    await reachReview(acceptorTerms);
    await acceptThroughToColumns();
    await backToTermsControl();
    await userEvent.click(ownSide());
    await forwardToColumns();

    const start = page.getByRole("button", { name: "Start exchange" });
    await expect.element(start).toBeDisabled();
    await expect
      .element(page.getByTestId("launch-blocked-reason"))
      .toHaveTextContent(
        "This exchange runs with the duplicate-matching setting you " +
          "accepted, which is not the one now on the terms step. Accept " +
          "again to apply the change, or set the control back.",
      );
    expect(lifecycleCalls).toHaveLength(0);

    // Restoring the accepted value runs: what the operator consented to is what
    // the exchange presents.
    await backToTermsControl();
    await userEvent.click(ownSide());
    await forwardToColumns();
    await expect.element(start).toBeEnabled();
    await userEvent.click(start);
    await vi.waitFor(() => expect(lifecycleCalls).toHaveLength(1));
  }, 39_400);

  test("blocks the accept when the invitation mirrors to terms no acceptance can run", async () => {
    // A sole-receiver invitation that also declares a payload.send mirrors to a
    // receive this party may not hold: the derivation refuses it on decode, with
    // no operator action. The seat reads that refusal in its render body, so it
    // must reach the operator as this step's own block -- naming the rule the
    // document broke -- rather than as a crash to the route's error page.
    await reachReview({
      ...acceptorTerms,
      output: { expectsOutput: true, shareWithPartner: false },
      payload: { send: [{ name: "dose" }] },
    });
    await expect
      .element(page.getByText("Cannot accept this invitation").first())
      .toBeInTheDocument();
    expect(app.container.textContent).toContain(
      "payload.receive must be empty when expects_output is false",
    );
    expect(
      page
        .getByRole("button", { name: "Continue: consent & your file" })
        .query(),
    ).toBeNull();
  });
});

describe("WebAcceptorScreen: the review's Allowed relays", () => {
  const KEPT_URL = "turn:partner.example.net:3478";
  const LEFT_OUT_URL = "turns:other.example.net:443?transport=tcp";
  const RESTRICTION_KEY = "alcove-relay-restriction";

  const allowedField = () =>
    page.getByRole("textbox", { name: "Allowed relays" });
  const setButton = () =>
    page.getByRole("button", { name: "Set Allowed relays" });
  const changeButton = () =>
    page.getByRole("button", { name: "Change Allowed relays" });
  const removeButton = () =>
    page.getByRole("button", { name: "Remove Allowed relays" });
  const doneButton = () => page.getByRole("button", { name: "Done" });
  const continueButton = () =>
    page.getByRole("button", { name: "Continue: consent & your file" });
  const pageText = () => document.body.textContent;

  afterEach(() => {
    window.localStorage.removeItem(RESTRICTION_KEY);
  });

  /** Open a webrtc invitation whose relay is `relay`, two TURN urls unless
   * given, none where `null`. */
  async function openInvitation(
    relay: { turn: Array<string> } | null = {
      turn: [KEPT_URL, LEFT_OUT_URL],
    },
  ) {
    const token: InvitationToken = {
      version: "1",
      linkageTerms: acceptorTerms,
      sharedSecret: generateSharedSecret(),
      connectionEndpoint: {
        channel: "webrtc",
        host: "127.0.0.1",
        port: 3000,
        path: "/api/",
        ...(relay !== null ? { relay } : {}),
      },
    };
    window.location.hash = await encodeInvitation(token);
    app.render(createElement(WebAcceptorScreen));
    await expect.element(continueButton()).toBeInTheDocument();
  }

  /** Open a webrtc invitation whose relay names two TURN urls. */
  async function openRelayInvitation() {
    await openInvitation();
    await expect.element(setButton()).toBeInTheDocument();
  }

  /** Open the field from its line and type `text` into it. */
  async function setRelays(text: string) {
    await setButton().click();
    await userEvent.fill(allowedField(), text);
  }

  /** From the consent step, accept a file and start the exchange. */
  async function acceptAndStart() {
    await expect
      .element(page.getByRole("heading", { level: 1 }))
      .toMatchTextContent("Consent & your file");
    await consentAndName();
    const fileInput = document.querySelector('input[type="file"]');
    await userEvent.upload(
      page.elementLocator(fileInput as HTMLElement),
      csvFile("first_name,last_name\nAlice,Smith\n"),
    );
    await expect
      .element(page.getByText("cohort_intake.csv", { exact: true }))
      .toBeInTheDocument();
    await userEvent.click(
      page.getByRole("button", { name: "Accept and continue" }),
    );
    await userEvent.click(page.getByRole("button", { name: "Start exchange" }));
    await vi.waitFor(() => expect(lifecycleCalls).toHaveLength(1));
  }

  test("starts as one line, whatever an earlier build stored for this browser", async () => {
    window.localStorage.setItem(
      RESTRICTION_KEY,
      JSON.stringify({ version: 1, allowedRelays: ["partner.example.net"] }),
    );
    await openRelayInvitation();

    await expect
      .element(page.getByText(ALLOWED_RELAYS_UNSET_SUMMARY))
      .toBeInTheDocument();
    expect(allowedField().query()).toBeNull();
    expect(pageText()).toContain(`TURN ${KEPT_URL}`);
    expect(pageText()).not.toContain(KEPT_BY_ALLOWED_RELAYS);
    expect(pageText()).not.toContain(LEFT_OUT_BY_ALLOWED_RELAYS);
    expect(pageText()).not.toContain(ACCEPTED_INVITATION_ALLOWED_RELAYS_SCOPE);
  });

  test("is not offered where neither the invitation nor the exchange names a relay", async () => {
    await openInvitation(null);

    expect(setButton().query()).toBeNull();
    expect(pageText()).not.toContain("Allowed relays");
  });

  test("is offered for an invitation naming no relay once the exchange's own relay lists one", async () => {
    await openInvitation(null);
    expect(setButton().query()).toBeNull();
    await setOwnRelay({ turn: [KEPT_URL] });

    await expect.element(setButton()).toBeInTheDocument();
  });

  test("opens on its action, empty, with the short description and the guide", async () => {
    await openRelayInvitation();

    await setButton().click();
    await expect.element(allowedField()).toHaveValue("");
    await expect.element(allowedField()).toHaveFocus();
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
        "https://alcoveproject.org/docs/WEB_APP#allowed-relays",
      );
  });

  test("once set, shows the list as one line, which Change opens and Remove clears", async () => {
    await openRelayInvitation();
    await setRelays("Partner.Example.net");
    await doneButton().click();

    await expect
      .element(page.getByText(allowedRelaysSummary(["partner.example.net"])))
      .toBeInTheDocument();
    await expect.element(changeButton()).toHaveFocus();
    expect(allowedField().query()).toBeNull();
    expect(pageText()).toContain(
      `TURN ${KEPT_URL} (${KEPT_BY_ALLOWED_RELAYS})`,
    );

    await changeButton().click();
    await expect.element(allowedField()).toHaveValue("Partner.Example.net");
    await doneButton().click();
    await removeButton().click();
    await expect.element(setButton()).toHaveFocus();
    expect(pageText()).not.toContain(KEPT_BY_ALLOWED_RELAYS);
  });

  test("Remove after the run stops listing a relay keeps the line, with focus on its action", async () => {
    await openInvitation(null);
    await setOwnRelay({ turn: [KEPT_URL] });
    await setRelays("partner.example.net");
    await doneButton().click();

    await removeOwnRelay();
    await removeButton().click();
    await expect.element(setButton()).toHaveFocus();
    expect(document.activeElement).not.toBe(document.body);
    expect(pageText()).toContain(ALLOWED_RELAYS_UNSET_SUMMARY);
  });

  test("the terms mark each TURN url kept or left out as the field is typed", async () => {
    await openRelayInvitation();

    await setRelays("partner.example.net");
    await expect
      .poll(pageText)
      .toContain(`TURN ${KEPT_URL} (${KEPT_BY_ALLOWED_RELAYS})`);
    expect(pageText()).toContain(
      `TURN ${LEFT_OUT_URL} (${LEFT_OUT_BY_ALLOWED_RELAYS})`,
    );
    expect(pageText()).toContain(ACCEPTED_INVITATION_ALLOWED_RELAYS_SCOPE);
    expect(pageText()).not.toContain(EXCHANGE_ALLOWED_RELAYS_SCOPE);

    await userEvent.clear(allowedField());
    await expect.poll(pageText).not.toContain(KEPT_BY_ALLOWED_RELAYS);
    expect(pageText()).not.toContain(LEFT_OUT_BY_ALLOWED_RELAYS);
    expect(pageText()).not.toContain(ACCEPTED_INVITATION_ALLOWED_RELAYS_SCOPE);
  });

  test("a line the field refuses shows its error in place of the marks, and holds Continue", async () => {
    await openRelayInvitation();
    const refusal = () => page.getByText(/^Line 1: enter /);

    await setRelays("turn:partner.example.net");
    await userEvent.tab();
    await expect.element(refusal()).toBeInTheDocument();
    await expect.element(refusal()).not.toHaveAttribute("role", "alert");
    await expect.element(allowedField()).toBeEnabled();
    await expect.element(doneButton()).toBeDisabled();
    await expect
      .element(allowedField())
      .toHaveAttribute("aria-invalid", "true");
    expect(pageText()).not.toContain(KEPT_BY_ALLOWED_RELAYS);
    expect(pageText()).not.toContain(LEFT_OUT_BY_ALLOWED_RELAYS);
    expect(pageText()).not.toContain(ACCEPTED_INVITATION_ALLOWED_RELAYS_SCOPE);

    await userEvent.click(continueButton());
    await expect.element(refusal()).toBeInTheDocument();
    expect(
      page.getByRole("heading", { name: "Consent & your file" }).query(),
    ).toBeNull();

    await userEvent.fill(allowedField(), "partner.example.net");
    await expect.poll(pageText).not.toContain("Line 1:");
    expect(pageText()).toContain(
      `TURN ${KEPT_URL} (${KEPT_BY_ALLOWED_RELAYS})`,
    );
    expect(pageText()).toContain(ACCEPTED_INVITATION_ALLOWED_RELAYS_SCOPE);
    await userEvent.click(continueButton());
    await expect
      .element(page.getByRole("heading", { level: 1 }))
      .toMatchTextContent("Consent & your file");
  });

  test("the run lists the relays the review committed", async () => {
    await openRelayInvitation();
    await setRelays("Partner.Example.net");
    await userEvent.click(continueButton());
    await acceptAndStart();

    expect(launchHarness.last?.allowedRelays).toEqual(["partner.example.net"]);
  });

  test("the run lists every relay where the field is left empty", async () => {
    window.localStorage.setItem(
      RESTRICTION_KEY,
      JSON.stringify({ version: 1, allowedRelays: ["partner.example.net"] }),
    );
    await openRelayInvitation();
    await userEvent.click(continueButton());
    await acceptAndStart();

    expect(launchHarness.last).toBeDefined();
    expect(launchHarness.last?.allowedRelays).toBeUndefined();
  });

  test("an edit after Continue sends Forward back to the review, and the run takes the edited list", async () => {
    await openRelayInvitation();
    await setRelays("partner.example.net");
    await userEvent.click(continueButton());
    await expect
      .element(page.getByRole("heading", { level: 1 }))
      .toMatchTextContent("Consent & your file");

    window.history.back();
    await expect
      .element(page.getByText(allowedRelaysSummary(["partner.example.net"])))
      .toBeInTheDocument();
    await changeButton().click();
    await expect.element(allowedField()).toHaveValue("partner.example.net");
    await userEvent.fill(allowedField(), "other.example.net");

    // The consent entry is rewritten to the review it settled on, in the same
    // popstate that would otherwise have shown the consent step.
    const landed = new Promise<void>((resolve) => {
      window.addEventListener("popstate", () => resolve(), { once: true });
    });
    window.history.forward();
    await landed;
    expect(
      (window.history.state as Record<string, unknown>)[STEP_STATE_KEY],
    ).toBe("review");
    await expect.element(allowedField()).toHaveValue("other.example.net");
    expect(
      page.getByRole("heading", { name: "Consent & your file" }).query(),
    ).toBeNull();

    await userEvent.click(continueButton());
    await acceptAndStart();
    expect(launchHarness.last?.allowedRelays).toEqual(["other.example.net"]);
  });

  const nextPopState = () =>
    new Promise<void>((resolve) => {
      window.addEventListener("popstate", () => resolve(), { once: true });
    });

  test("Back from the started exchange shows the launched list, fixed", async () => {
    expectConsole(
      "error",
      "Error: standardization output name contradicts the terms",
    );
    await openRelayInvitation();
    await setRelays("Partner.Example.net");
    await userEvent.click(continueButton());
    await acceptAndStart();

    let landed = nextPopState();
    window.history.go(-3);
    await landed;
    await expect
      .element(page.getByText(allowedRelaysSummary(["partner.example.net"])))
      .toBeInTheDocument();
    expect(changeButton().query()).toBeNull();
    expect(removeButton().query()).toBeNull();
    expect(allowedField().query()).toBeNull();
    expect(pageText()).toContain(
      `TURN ${KEPT_URL} (${KEPT_BY_ALLOWED_RELAYS})`,
    );
    expect(pageText()).toContain(
      `TURN ${LEFT_OUT_URL} (${LEFT_OUT_BY_ALLOWED_RELAYS})`,
    );
    expect(pageText()).toContain(ACCEPTED_INVITATION_ALLOWED_RELAYS_SCOPE);

    // A recovery that discards the launch frees the field again.
    landed = nextPopState();
    window.history.go(3);
    await landed;
    await expect
      .element(page.getByRole("heading", { name: "Exchange in progress" }))
      .toBeInTheDocument();
    lifecycleCall(0).onError({
      category: "config",
      error: new Error("standardization output name contradicts the terms"),
    });
    await page.getByRole("button", { name: "Back to your columns" }).click();
    await expect
      .element(page.getByRole("heading", { name: "Confirm your columns" }))
      .toBeInTheDocument();
    landed = nextPopState();
    window.history.go(-4);
    await landed;
    await changeButton().click();
    await expect.element(allowedField()).toBeEnabled();
    await expect.element(allowedField()).toHaveValue("Partner.Example.net");
  });

  test("Back from an exchange started with no list shows every relay, fixed", async () => {
    await openRelayInvitation();
    await userEvent.click(continueButton());
    await acceptAndStart();

    const landed = nextPopState();
    window.history.go(-3);
    await landed;
    await expect
      .element(page.getByText(ALLOWED_RELAYS_UNSET_SUMMARY))
      .toBeInTheDocument();
    expect(setButton().query()).toBeNull();
    expect(allowedField().query()).toBeNull();
    expect(pageText()).not.toContain(KEPT_BY_ALLOWED_RELAYS);
    expect(pageText()).not.toContain(LEFT_OUT_BY_ALLOWED_RELAYS);
    expect(pageText()).not.toContain(ACCEPTED_INVITATION_ALLOWED_RELAYS_SCOPE);
  });
});
