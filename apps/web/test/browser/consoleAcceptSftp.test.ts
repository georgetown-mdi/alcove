/// <reference types="@vitest/browser-playwright/context" />

import { afterEach, describe, expect, test, vi } from "vitest";

import { page, userEvent } from "vitest/browser";

import { createElement } from "react";

// Load Mantine's stylesheet so components render with their real geometry.
import "@mantine/core/styles.css";

import {
  encodeInvitation,
  endpointRequiresRetainedFiles,
} from "@alcove/exchange-file/invitation";
import { generateSharedSecret } from "@alcove/connection-settings/connection";

import { ConsoleAcceptorScreen } from "@console/ConsoleAcceptorScreen";
import { INVITATION_REFERENCE_PATTERN } from "@alcove/console-job-api/invitationFile";
import { SERVER_JOB_KEEP_OPEN_BODY } from "@exchange/RunSurface";
import { SFTP_DIRECTORIES_MISMATCH_TITLE } from "@console/SftpAuthoringForm";
import { SPLIT_PAIR_RETAIN_LOCKED_REASON } from "@exchange/exchangeFilesModel";
import { SPLIT_RENDEZVOUS_RETAIN_REQUIREMENT } from "@console/filedropRendezvousChoice";

import {
  invitationReviewAnswer,
  isInvitationReviewUrl,
} from "@alcove/testkit/reviewedInvitation";

import { createAppMount, flushPendingUpdates } from "./renderApp";
import { expectConsole } from "./expectedConsole";
import { heldLineColor } from "./heldStep";

import type {
  ConnectionEndpoint,
  InvitationToken,
} from "@alcove/exchange-file/invitation";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";

// The CONSOLE acceptor seat over SFTP: the operator authors the connection to the
// SFTP server the PARTNER named in the invitation before the console can run the
// accept. The invitation endpoint has only the credential-free locator
// (host/port/path); the operator supplies the username, the required host-key
// fingerprint, and the credential. No invitation field flows into any of those.
// The hosted acceptor journey (which rejects SFTP outright) stays pinned by
// acceptJourney.test.ts.

vi.mock("@tanstack/react-router", async () =>
  (await import("./moduleMocks")).reactRouterMock(),
);

vi.mock("@utils/clientConfig", async (importOriginal) =>
  (await import("../utils/clientConfigMock")).consoleClientConfigMock(
    importOriginal,
  ),
);

// The unsupported gate and the server-job accept never dial.
vi.mock("@psi/transport/rendezvous", async () =>
  (await import("./moduleMocks")).rendezvousMock(),
);

const FINGERPRINT = `SHA256:${"A".repeat(43)}`;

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

async function encodeToken(endpoint: ConnectionEndpoint): Promise<string> {
  const token: InvitationToken = {
    version: "1",
    linkageTerms: inviterTerms,
    sharedSecret: generateSharedSecret(),
    expires: new Date(Date.now() + 3600 * 1000).toISOString(),
    connectionEndpoint: endpoint,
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

// A single-directory SFTP endpoint: the partner-named rendezvous server, holding
// only its credential-free locator.
const SFTP_ENDPOINT: ConnectionEndpoint = {
  channel: "sftp",
  host: "sftp.partner.example",
  port: 2022,
  path: "/drop",
};
// A split inbound/outbound SFTP endpoint, named from the inviter's side.
const SPLIT_SFTP_ENDPOINT: ConnectionEndpoint = {
  channel: "sftp",
  host: "sftp.partner.example",
  inboundPath: "/in",
  outboundPath: "/out",
};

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

interface CapturedRequest {
  url: string;
  method: string;
  body?: string;
}

// A split-provisioned console: two rendezvous mounts, which the operator set up for
// their own shared-folder exchanges. An SFTP accept takes its directories from the
// partner's endpoint, so this provisioning is none of its business.
const SPLIT_RENDEZVOUS = {
  configured: true,
  split: true,
  locator: "from-partner",
  folderName: "from-partner",
  outboundLocator: "to-partner",
  outboundFolderName: "to-partner",
};

/** The same-origin job API a console SFTP accept drives: the mounted work file and
 * its profile, the sftp connection endpoints (GET reports the effective connection,
 * PUT authors it and flips GET to report it), and the job POST plus event stream.
 * PUT/POST bodies are captured so the test can assert what left the browser.
 * `rendezvous` is the console's own filedrop provisioning, unmounted by default;
 * `jobStatus` is what the job's status GET reports. */
function stubSftpAccept(
  rendezvous: unknown = { configured: false },
  jobStatus = "running",
): {
  captured: Array<CapturedRequest>;
  emitEvent: (event: object) => void;
  closeEvents: () => void;
  hasEventStream: () => boolean;
  heldConnection: () => unknown;
} {
  const captured: Array<CapturedRequest> = [];
  const realFetch = window.fetch.bind(window);
  const encoder = new TextEncoder();
  let sse: ReadableStreamDefaultController<Uint8Array> | undefined;
  let sftp: unknown = { configured: false };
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
      // The accept page's review of its invitation, answered uncaptured.
      if (isInvitationReviewUrl(url))
        return invitationReviewAnswer(url, init?.body);
      const method = init?.method ?? "GET";
      captured.push({
        url,
        method,
        body: typeof init?.body === "string" ? init.body : undefined,
      });
      if (url === "/api/jobs/rendezvous")
        return Promise.resolve(jsonResponse(rendezvous));
      if (url === "/api/jobs/inputs")
        return Promise.resolve(
          jsonResponse({ configured: true, files: [ACCEPT_FILE] }),
        );
      if (url.startsWith("/api/jobs/inputs/profile"))
        return Promise.resolve(jsonResponse(ACCEPT_PROFILE));
      if (url === "/api/jobs/inputs/coverage")
        return Promise.resolve(jsonResponse({ rates: [] }));
      if (url === "/api/jobs/sftp") {
        if (method === "PUT") {
          const parsed = JSON.parse(
            typeof init?.body === "string" ? init.body : "{}",
          ) as {
            host?: string;
            port?: number;
            username?: string;
            hostKeyFingerprint?: string;
            path?: string;
            inboundPath?: string;
            outboundPath?: string;
          };
          const projection: Record<string, unknown> = {
            configured: true,
            host: parsed.host,
            username: parsed.username,
            hostKeyFingerprint: parsed.hostKeyFingerprint,
          };
          if (parsed.port !== undefined) projection.port = parsed.port;
          if (parsed.path !== undefined) projection.path = parsed.path;
          if (parsed.inboundPath !== undefined)
            projection.inboundPath = parsed.inboundPath;
          if (parsed.outboundPath !== undefined)
            projection.outboundPath = parsed.outboundPath;
          sftp = projection;
          return Promise.resolve(jsonResponse(projection));
        }
        if (method === "DELETE") {
          sftp = { configured: false };
          return Promise.resolve(new Response(null, { status: 204 }));
        }
        return Promise.resolve(jsonResponse(sftp));
      }
      if (url === "/api/jobs")
        return Promise.resolve(jsonResponse({ id: "job-7" }, 201));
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
      if (url === "/api/jobs/job-7")
        return Promise.resolve(
          method === "DELETE"
            ? new Response(null, { status: 204 })
            : jsonResponse({
                status: jobStatus,
                recordAvailable: false,
                recordUnavailableReason: "no-record",
              }),
        );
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
    heldConnection: () => sftp,
  };
}

const app = createAppMount();

afterEach(async () => {
  await flushPendingUpdates();
  app.unmount();
  window.location.hash = "";
  window.localStorage.clear();
  vi.unstubAllGlobals();
});

/** Review -> consent -> confirm columns: accept the terms, pick the mounted file,
 * and land on the columns step where the SFTP connection is authored. */
async function reachColumnsStep() {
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

describe("the file on the console's consent step", () => {
  const accept = () =>
    page.getByRole("button", { name: "Accept and continue" });

  async function reachFile() {
    window.location.hash = await encodeToken(SFTP_ENDPOINT);
    app.render(createElement(ConsoleAcceptorScreen));
    await page
      .getByRole("button", { name: "Continue: consent & your file" })
      .click();
    await userEvent.fill(page.getByLabelText("Your name"), "Sam Alvarez");
    await page.getByRole("checkbox").click();
  }

  test("one that cannot be read holds the step with the red line until one is read", async () => {
    stubSftpAccept();
    const answered = window.fetch.bind(window);
    let fails = true;
    vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) =>
      fails && String(input).startsWith("/api/jobs/inputs/profile")
        ? Promise.resolve(new Response(null, { status: 500 }))
        : answered(input, init),
    );
    await reachFile();
    await page.getByRole("button", { name: "Select cohort.csv" }).click();
    expect(
      await heldLineColor("Choose a file that can be used to proceed."),
    ).toBe("red");
    await expect.element(accept()).toBeDisabled();
    fails = false;
    await page.getByRole("button", { name: "Try again" }).click();
    await expect.element(accept()).toBeEnabled();
    expect(page.getByText(/to proceed\.$/).query()).toBeNull();
  });

  test("a separator not typed yet has the gray line, and one refused the red", async () => {
    stubSftpAccept();
    await reachFile();
    await page.getByRole("button", { name: "Select cohort.csv" }).click();
    await userEvent.selectOptions(
      page.getByLabelText("How your file separates fields"),
      "Other",
    );
    const line = "Enter a field separator your file uses to proceed.";
    expect(await heldLineColor(line)).toBe("gray");
    await expect.element(accept()).toBeDisabled();
    await userEvent.fill(
      page.getByLabelText("Field separator character"),
      "ab",
    );
    expect(await heldLineColor(line)).toBe("red");
    await expect.element(accept()).toBeDisabled();
  });
});

describe("console SFTP accept: a split-directory invitation", () => {
  test("pre-fills the pair from this party's side, and one click restores it", async () => {
    stubSftpAccept();
    window.location.hash = await encodeToken(SPLIT_SFTP_ENDPOINT);
    app.render(createElement(ConsoleAcceptorScreen));
    await reachColumnsStep();

    // The partner writes to /out and reads from /in, so this party reads from
    // /out and writes to /in.
    await expect
      .element(
        page.getByText("sftp.partner.example in /out out /in", {
          exact: false,
        }),
      )
      .toBeInTheDocument();
    await expect
      .element(
        page.getByRole("heading", {
          level: 2,
          name: "Connect to your partner's SFTP server",
        }),
      )
      .toBeInTheDocument();
    await page.getByRole("button", { name: "Set up connection" }).click();
    await expect
      .element(page.getByLabelText("SFTP server address"))
      .toHaveValue("sftp.partner.example");
    await expect
      .element(page.getByLabelText("Folder your partner writes to"))
      .toHaveValue("/out");
    await expect
      .element(page.getByLabelText("Folder you write to"))
      .toHaveValue("/in");
    expect(app.container.textContent).not.toContain(
      SFTP_DIRECTORIES_MISMATCH_TITLE,
    );

    // One folder for both cannot meet the partner's pair: the form warns and
    // changes nothing until the operator takes the invitation's folders.
    await page.getByRole("button", { name: "Use one folder" }).click();
    await expect
      .element(page.getByText(SFTP_DIRECTORIES_MISMATCH_TITLE))
      .toBeInTheDocument();
    await expect
      .element(page.getByLabelText("Folder", { exact: true }))
      .toHaveValue("/out");
    await page
      .getByRole("button", { name: "Use the invitation's folders" })
      .click();
    await expect
      .element(page.getByLabelText("Folder you write to"))
      .toHaveValue("/in");
    expect(app.container.textContent).not.toContain(
      SFTP_DIRECTORIES_MISMATCH_TITLE,
    );
  });

  test("saves the pair with retain mode off, then shows retain on and locked and runs keeping every file", async () => {
    const api = stubSftpAccept();
    window.location.hash = await encodeToken(SPLIT_SFTP_ENDPOINT);
    app.render(createElement(ConsoleAcceptorScreen));
    await reachColumnsStep();

    await page.getByRole("button", { name: "Set up connection" }).click();
    await userEvent.fill(page.getByLabelText("Username"), "linkage");
    await userEvent.fill(
      page.getByLabelText("Server fingerprint"),
      FINGERPRINT,
    );
    await userEvent.fill(
      page.getByLabelText("File reference"),
      "@/run/secrets/partner-key",
    );
    await page.getByRole("button", { name: "Save connection" }).click();
    await expect.element(page.getByText("Ready to try")).toBeInTheDocument();
    const put = api.captured.find(
      (request) => request.url === "/api/jobs/sftp" && request.method === "PUT",
    );
    expect(JSON.parse(put?.body ?? "{}")).toMatchObject({
      inboundPath: "/out",
      outboundPath: "/in",
    });
    await page.getByRole("button", { name: /How files are handled/ }).click();
    const retain = page.getByLabelText("Keep every exchange file");
    await expect.element(retain).toBeChecked();
    await expect.element(retain).toBeDisabled();
    await expect
      .element(page.getByText(SPLIT_PAIR_RETAIN_LOCKED_REASON))
      .toBeInTheDocument();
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
    const post = api.captured.find(
      (request) => request.url === "/api/jobs" && request.method === "POST",
    );
    const intent = JSON.parse(post?.body ?? "{}") as {
      options?: Record<string, unknown>;
    };
    expect(intent.options).toMatchObject({ retainFiles: true });
  });
});

describe("console SFTP accept: author-then-launch", () => {
  test("says a field is blank over a character in the invitation's value", async () => {
    stubSftpAccept();
    window.location.hash = await encodeToken({
      ...SFTP_ENDPOINT,
      path: "/data\u3164",
    });
    app.render(createElement(ConsoleAcceptorScreen));
    await reachColumnsStep();
    await page.getByRole("button", { name: "Set up connection" }).click();
    await expect
      .element(page.getByLabelText("Folder", { exact: true }))
      .toHaveValue("");
    expect(app.container.textContent).toContain(
      "A field is blank because the invitation's value for it has a " +
        "character this form cannot fill in. Type that value from the " +
        "invitation your partner sent.",
    );
  });

  test("blocks launch until the operator authors a connection with a fingerprint", async () => {
    stubSftpAccept();
    window.location.hash = await encodeToken(SFTP_ENDPOINT);
    app.render(createElement(ConsoleAcceptorScreen));
    await reachColumnsStep();

    // The partner-named server is shown, and launch is blocked with an explanatory
    // note until the connection is authored.
    await expect
      .element(page.getByText("sftp.partner.example:2022", { exact: false }))
      .toBeInTheDocument();
    await expect
      .element(page.getByTestId("launch-blocked-reason"))
      .toHaveTextContent(
        "Set up the SFTP connection above before you can start.",
      );
    await expect
      .element(page.getByRole("button", { name: "Start exchange" }))
      .toBeDisabled();
  });

  test("authors from the operator's own fields and runs on the console", async () => {
    const api = stubSftpAccept();
    window.location.hash = await encodeToken(SFTP_ENDPOINT);
    app.render(createElement(ConsoleAcceptorScreen));
    await reachColumnsStep();

    // The partner-supplied locator is shown before authoring.
    await expect
      .element(page.getByText("sftp.partner.example:2022", { exact: false }))
      .toBeInTheDocument();

    // Opening the form pre-fills the locator into the editable server and
    // directory fields; no invitation field reaches a credential or the
    // fingerprint.
    await page.getByRole("button", { name: "Set up connection" }).click();
    await expect
      .element(page.getByLabelText("SFTP server address"))
      .toHaveValue("sftp.partner.example");
    await expect
      .element(page.getByLabelText("Folder", { exact: true }))
      .toHaveValue("/drop");
    await expect
      .element(page.getByLabelText("Server fingerprint"))
      .toHaveValue("");
    await userEvent.fill(page.getByLabelText("Username"), "linkage");
    await userEvent.fill(
      page.getByLabelText("Server fingerprint"),
      FINGERPRINT,
    );
    await userEvent.fill(
      page.getByLabelText("File reference"),
      "@/run/secrets/partner-key",
    );
    await page.getByRole("button", { name: "Save connection" }).click();

    // The PUT held the partner's locator (host/port/path) as the connection
    // target, and the operator's own username, fingerprint, and credential -- no
    // invitation field reached the credential or the fingerprint.
    const put = api.captured.find(
      (request) => request.url === "/api/jobs/sftp" && request.method === "PUT",
    );
    expect(put).toBeDefined();
    const body = JSON.parse(put?.body ?? "{}") as Record<string, unknown>;
    expect(body.host).toBe("sftp.partner.example");
    expect(body.port).toBe(2022);
    expect(body.path).toBe("/drop");
    expect(body.username).toBe("linkage");
    expect(body.hostKeyFingerprint).toBe(FINGERPRINT);
    expect(body.credential).toEqual({
      kind: "ref",
      ref: "@/run/secrets/partner-key",
      credType: "password",
    });

    // The card flips to the authored state and launch unblocks.
    await expect.element(page.getByText("Ready to try")).toBeInTheDocument();
    await expect
      .element(page.getByRole("button", { name: "Start exchange" }))
      .toBeEnabled();

    // Start the exchange: the console runs it as a server job on the sftp arm.
    await page.getByRole("button", { name: "Start exchange" }).click();
    await expect
      .element(page.getByRole("heading", { level: 1 }))
      .toMatchTextContent("Exchange in progress");
    await expect
      .element(page.getByText(SERVER_JOB_KEEP_OPEN_BODY))
      .toBeInTheDocument();

    // The job POST rode the sftp intent arm; the console reads the authored
    // connection, so no host, credential, or fingerprint is in the intent body.
    const post = api.captured.find(
      (request) => request.url === "/api/jobs" && request.method === "POST",
    );
    const intent = JSON.parse(post?.body ?? "{}") as Record<string, unknown>;
    expect(intent.channel).toBe("sftp");
    // An acceptance: the console's `alcove accept` reads the terms and the
    // secret off the invitation, so neither rides the body.
    expect(intent.side).toBe("acceptor");
    expect(intent.invitationReference).toMatch(INVITATION_REFERENCE_PATTERN);
    expect(intent).not.toHaveProperty("invitation");
    expect(intent).not.toHaveProperty("linkageTerms");
    expect(intent).not.toHaveProperty("sharedSecret");
    const intentText = post?.body ?? "";
    expect(intentText).not.toContain(FINGERPRINT);
    expect(intentText).not.toContain("partner-key");

    // Settle the run from the console's event stream.
    await vi.waitFor(() => expect(api.hasEventStream()).toBe(true));
    api.emitEvent({ v: 1, type: "result", resultWritten: true });
    api.closeEvents();
    await expect
      .element(page.getByRole("heading", { level: 1 }))
      .toMatchTextContent("Exchange complete");
  });

  test("a split-provisioned console does not gate a single-directory SFTP accept", async () => {
    stubSftpAccept(SPLIT_RENDEZVOUS);
    window.location.hash = await encodeToken(SFTP_ENDPOINT);
    app.render(createElement(ConsoleAcceptorScreen));
    await reachColumnsStep();

    await page.getByRole("button", { name: "Set up connection" }).click();
    await userEvent.fill(page.getByLabelText("Username"), "linkage");
    await userEvent.fill(
      page.getByLabelText("Server fingerprint"),
      FINGERPRINT,
    );
    await userEvent.fill(
      page.getByLabelText("File reference"),
      "@/run/secrets/partner-key",
    );
    await page.getByRole("button", { name: "Save connection" }).click();
    await expect.element(page.getByText("Ready to try")).toBeInTheDocument();

    // The console's two rendezvous mounts are its FILEDROP provisioning. This
    // accept meets the partner on the server the invitation names, in the one
    // remote directory it names, so the split-rendezvous retain requirement is not
    // its rule and cannot stand between the operator and the launch.
    await expect
      .element(page.getByRole("button", { name: "Start exchange" }))
      .toBeEnabled();
    expect(app.container.textContent).not.toContain(
      SPLIT_RENDEZVOUS_RETAIN_REQUIREMENT,
    );

    // Nor do they lock retain mode: one remote directory leaves it the
    // operator's choice.
    await page.getByRole("button", { name: /How files are handled/ }).click();
    const retain = page.getByLabelText("Keep every exchange file");
    await expect.element(retain).not.toBeChecked();
    await expect.element(retain).toBeEnabled();
    expect(app.container.textContent).not.toContain(
      SPLIT_PAIR_RETAIN_LOCKED_REASON,
    );
  });
});

describe("console SFTP accept: the connection the console holds", () => {
  const isSftpDelete = (request: CapturedRequest) =>
    request.url === "/api/jobs/sftp" && request.method === "DELETE";
  const isSftpPut = (request: CapturedRequest) =>
    request.url === "/api/jobs/sftp" && request.method === "PUT";

  async function authorConnection() {
    await page.getByRole("button", { name: "Set up connection" }).click();
    await userEvent.fill(page.getByLabelText("Username"), "linkage");
    await userEvent.fill(
      page.getByLabelText("Server fingerprint"),
      FINGERPRINT,
    );
    await userEvent.fill(
      page.getByLabelText("File reference"),
      "@/run/secrets/partner-key",
    );
    await page.getByRole("button", { name: "Save connection" }).click();
    await expect.element(page.getByText("Ready to try")).toBeInTheDocument();
  }

  test("a server that cannot be reached returns to the connection, filled in, with no new invitation", async () => {
    const cliMessage = "The SFTP server sftp.partner.example did not answer.";
    expectConsole("error", `RelayedSelfExplainingError: ${cliMessage}`);
    const api = stubSftpAccept(undefined, "failed");
    window.location.hash = await encodeToken({
      channel: "sftp",
      host: "sftp.partner.example",
      path: "/drop",
    });
    app.render(createElement(ConsoleAcceptorScreen));
    await reachColumnsStep();
    await authorConnection();
    await page.getByRole("button", { name: "Start exchange" }).click();
    await vi.waitFor(() => expect(api.hasEventStream()).toBe(true));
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
    await page.getByRole("button", { name: "Back to your columns" }).click();
    await page.getByRole("button", { name: "Edit connection" }).click();
    await expect
      .element(page.getByLabelText("Username"))
      .toHaveValue("linkage");
    await expect
      .element(page.getByLabelText("Server fingerprint"))
      .toHaveValue(FINGERPRINT);
  });

  test("the invitation's server fills in no username and no fingerprint", async () => {
    stubSftpAccept();
    window.location.hash = await encodeToken({
      channel: "sftp",
      host: "sftp.partner.example",
      path: "/drop",
    });
    app.render(createElement(ConsoleAcceptorScreen));
    await reachColumnsStep();
    await page.getByRole("button", { name: "Set up connection" }).click();
    await expect
      .element(page.getByLabelText("SFTP server address"))
      .toHaveValue("sftp.partner.example");
    await expect.element(page.getByLabelText("Username")).toHaveValue("");
    await expect
      .element(page.getByLabelText("Server fingerprint"))
      .toHaveValue("");
  });

  test("accepting a new invitation clears the connection held for the last one", async () => {
    const api = stubSftpAccept();
    window.location.hash = await encodeToken(SFTP_ENDPOINT);
    app.render(createElement(ConsoleAcceptorScreen));
    await reachColumnsStep();
    await authorConnection();
    const putIndex = api.captured.findIndex(isSftpPut);
    expect(api.heldConnection()).toMatchObject({ configured: true });

    await flushPendingUpdates();
    app.unmount();
    window.location.hash = await encodeToken({
      channel: "sftp",
      host: "sftp.next-partner.example",
      path: "/drop",
    });
    app.render(createElement(ConsoleAcceptorScreen));

    await vi.waitFor(() =>
      expect(api.captured.map(isSftpDelete).lastIndexOf(true)).toBeGreaterThan(
        putIndex,
      ),
    );
    expect(api.heldConnection()).toEqual({ configured: false });
    await reachColumnsStep();
    await expect
      .element(page.getByRole("button", { name: "Set up connection" }))
      .toBeInTheDocument();
    await expect
      .element(page.getByRole("button", { name: "Start exchange" }))
      .toBeDisabled();
  });

  test("Try again runs over the connection the operator authored", async () => {
    expectConsole(
      "error",
      "RelayedTerminalError: the exchange stopped before it finished",
    );
    const api = stubSftpAccept(undefined, "failed");
    window.location.hash = await encodeToken(SFTP_ENDPOINT);
    app.render(createElement(ConsoleAcceptorScreen));
    await reachColumnsStep();
    await authorConnection();
    const putIndex = api.captured.findIndex(isSftpPut);

    await page.getByRole("button", { name: "Start exchange" }).click();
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
      .not.toHaveAttribute("data-asks-first");

    await page.getByRole("button", { name: "Try again" }).click();
    await vi.waitFor(() =>
      expect(
        api.captured.filter(
          (request) => request.url === "/api/jobs" && request.method === "POST",
        ),
      ).toHaveLength(2),
    );
    expect(
      api.captured.some(
        (request) =>
          request.url === "/api/jobs/job-7" && request.method === "DELETE",
      ),
    ).toBe(true);
    expect(api.captured.map(isSftpDelete).lastIndexOf(true)).toBeLessThan(
      putIndex,
    );
    expect(api.heldConnection()).toMatchObject({ configured: true });
  });
});
