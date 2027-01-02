/// <reference types="@vitest/browser-playwright/context" />

import { afterEach, describe, expect, test, vi } from "vitest";

import { page, userEvent } from "vitest/browser";

import { createElement } from "react";

// Load Mantine's stylesheet so components render with their real geometry.
import "@mantine/core/styles.css";

import { decodeInvitation } from "@alcove/exchange-file/invitation";

import {
  EMPTY_PASSPHRASE_PASTE,
  PASSPHRASE_REQUIRES_PRIVATE_KEY,
} from "@console/sftpConnectionForm";
import {
  SPLIT_DIRECTORY_OUTBOUND_REQUIREMENT,
  UNREADABLE_HOST_PASTE,
} from "@psi/sftpServerFields";
import { ConsoleInviterScreen } from "@console/ConsoleInviterScreen";
import { FINGERPRINT_OF_ANOTHER_SERVER } from "@console/SftpAuthoringForm";
import { SftpCredentialWarnings } from "@console/SftpCredentialWarnings";
import styles from "@styles/app.module.css";

import { createAppMount, flushPendingUpdates } from "./renderApp";
import { pasteText, shownAndHeldText } from "./pasteText";
import { mintedInvitationResponse } from "./consoleMint";
import { reachReviewCreate as reachSharedReviewCreate } from "./acceptFixtures";

// The console SFTP connection-authoring flow: the operator drives PUT /api/jobs/sftp
// from a file-reference credential (a secrets-mount locator or a typed @path). This
// suite exercises the console build; the hosted behaviors stay pinned by exchange.test.ts.
vi.mock("@tanstack/react-router", async () =>
  (await import("./moduleMocks")).reactRouterMock(),
);

vi.mock("@utils/clientConfig", async (importOriginal) =>
  (await import("../utils/clientConfigMock")).consoleClientConfigMock(
    importOriginal,
  ),
);

vi.mock("@psi/transport/rendezvous", async () =>
  (await import("./moduleMocks")).rendezvousMock(),
);

const FINGERPRINT = `SHA256:${"A".repeat(43)}`;
// A distinct valid fingerprint the probe returns, so a test can tell a
// probe-filled pin apart from a typed one.
const PROBE_FINGERPRINT = `SHA256:${"B".repeat(42)}A`;

// The fixed first-party name the console gives the field the peer's bytes land
// in: the string the browser resolves as that field's accessible name, which is
// what a screen reader announces ahead of the bytes.
const PEER_BYTES_LABEL = "Bytes that answered the port";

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

// The secrets mount: a loose password file and an .ssh directory with a key.
const SECRETS_ROOT = [
  { name: ".ssh", kind: "dir" },
  { name: "partner-password", kind: "file" },
];
const SECRETS_SSH = [{ name: "id_ed25519", kind: "file" }];

interface CapturedRequest {
  url: string;
  method: string;
  body?: string;
}

interface StubOptions {
  /** The initial sftp state the GET reports. */
  sftp?: unknown;
  /** Force the PUT /api/jobs/sftp response status (e.g. 413) instead of
   * authoring the connection. */
  putStatus?: number;
  /** Non-blocking credential warnings the PUT /api/jobs/sftp projection holds,
   * as the server returns when a credential resolves inside an excluded dir. */
  putWarnings?: Array<string>;
  /** The POST /api/jobs/sftp/probe response. Defaults to a 200 ok envelope
   * holding {@link PROBE_FINGERPRINT}; a `{status, body}` lets a test drive an
   * unreachable/error outcome. */
  probe?: { status?: number; body?: unknown };
  /** Gates the probe responses wait on, taken in order: the nth probe's response
   * settles when the nth promise does, so a test can act on the form while a
   * probe is in flight (the real one runs for as long as ~15s). A
   * probe past the end of the list settles immediately. */
  probeGates?: Array<Promise<void>>;
  /** Answer the secrets listing as a console with no secrets directory, so the
   * credential picker browses the working folder. */
  noSecretsMount?: boolean;
}

/** One held-open probe response, standing in for the seconds the real probe
 * spends reading the server. */
function createProbeGate(): { promise: Promise<void>; settle: () => void } {
  let settle = (): void => {};
  const promise = new Promise<void>((resolve) => {
    settle = resolve;
  });
  return { promise, settle };
}

/** The same-origin job API, stubbed at the global fetch boundary. PUT /api/jobs/sftp
 * captures the body and flips the GET to report the authored connection. */
function stubJobApi(options: StubOptions = {}): {
  captured: Array<CapturedRequest>;
} {
  const captured: Array<CapturedRequest> = [];
  const realFetch = window.fetch.bind(window);
  let sftp: unknown = options.sftp ?? { configured: false };
  let probeCount = 0;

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
      const method = init?.method ?? "GET";
      captured.push({
        url,
        method,
        body: typeof init?.body === "string" ? init.body : undefined,
      });
      if (url === "/api/jobs/inputs")
        return Promise.resolve(
          jsonResponse({ configured: true, files: [CLIENTS_FILE] }),
        );
      if (url.startsWith("/api/jobs/inputs/profile"))
        return Promise.resolve(jsonResponse(CLIENTS_PROFILE));
      if (url === "/api/jobs/inputs/coverage")
        return Promise.resolve(jsonResponse({ rates: [] }));
      if (url === "/api/jobs/rendezvous")
        return Promise.resolve(jsonResponse({ configured: false }));
      if (
        options.noSecretsMount === true &&
        url.startsWith("/api/jobs/mounts/secrets/entries")
      )
        return Promise.resolve(
          jsonResponse({ configured: false, readable: true, entries: [] }),
        );
      if (url.startsWith("/api/jobs/mounts/folder/entries"))
        return Promise.resolve(
          jsonResponse({
            configured: true,
            readable: true,
            entries: [{ name: "sftp-password.txt", kind: "file" }],
          }),
        );
      if (url.startsWith("/api/jobs/mounts/secrets/entries")) {
        const params = new URL(url, "http://localhost").searchParams;
        const subPath = params.getAll("subPath");
        const entries =
          subPath.join("/") === ".ssh" ? SECRETS_SSH : SECRETS_ROOT;
        return Promise.resolve(
          jsonResponse({ configured: true, readable: true, entries }),
        );
      }
      if (url === "/api/jobs/sftp/probe") {
        const probe = options.probe ?? {
          status: 200,
          body: {
            status: "ok",
            fingerprint: PROBE_FINGERPRINT,
            keyType: "ssh-ed25519",
          },
        };
        const respond = () =>
          probe.body !== undefined
            ? jsonResponse(probe.body, probe.status ?? 200)
            : new Response(null, { status: probe.status ?? 200 });
        const gate = options.probeGates?.[probeCount++];
        return gate !== undefined
          ? gate.then(respond)
          : Promise.resolve(respond());
      }
      if (url === "/api/jobs/sftp") {
        if (method === "PUT") {
          if (options.putStatus !== undefined)
            return Promise.resolve(
              new Response(null, { status: options.putStatus }),
            );
          const parsed = JSON.parse(
            typeof init?.body === "string" ? init.body : "{}",
          ) as { host?: string; port?: number; path?: string };
          const projection: Record<string, unknown> = {
            configured: true,
            host: parsed.host,
          };
          if (parsed.port !== undefined) projection.port = parsed.port;
          if (parsed.path !== undefined) projection.path = parsed.path;
          if (options.putWarnings !== undefined)
            projection.credentialWarnings = options.putWarnings;
          sftp = projection;
          return Promise.resolve(jsonResponse(projection));
        }
        if (method === "DELETE") {
          sftp = { configured: false };
          return Promise.resolve(new Response(null, { status: 204 }));
        }
        return Promise.resolve(jsonResponse(sftp));
      }
      if (url === "/api/jobs/invitation" && method === "POST")
        return mintedInvitationResponse(
          typeof init?.body === "string" ? init.body : undefined,
          { sftp },
        );
      if (url === "/api/jobs")
        return Promise.resolve(jsonResponse({ id: "job-7" }, 201));
      if (url === "/api/jobs/job-7/events")
        return Promise.resolve(
          new Response(new ReadableStream<Uint8Array>({ start() {} }), {
            status: 200,
            headers: { "Content-Type": "text/event-stream" },
          }),
        );
      return Promise.resolve(new Response(null, { status: 404 }));
    },
  );

  return { captured };
}

const app = createAppMount();

afterEach(async () => {
  await flushPendingUpdates();
  app.unmount();
  window.localStorage.clear();
  vi.unstubAllGlobals();
});

const reachReviewCreate = () => reachSharedReviewCreate({ console: true });

/** Open the authoring form and fill the recognizable connection fields. */
async function openAndFillForm() {
  await page.getByRole("button", { name: "Set up connection" }).click();
  await userEvent.fill(
    page.getByLabelText("SFTP server address"),
    "sftp.partner.example",
  );
  await userEvent.fill(page.getByLabelText("Username"), "linkage");
  await userEvent.fill(page.getByLabelText("Server fingerprint"), FINGERPRINT);
}

/** Mount the screen, walk to the authoring form, and run one probe the console
 * diagnoses as a non-SSH answer holding `excerpt`. Returns the field the peer's
 * bytes render in. */
async function probeWithExcerpt(excerpt: string): Promise<HTMLTextAreaElement> {
  stubJobApi({
    probe: {
      status: 200,
      body: {
        status: "unreachable",
        peerAnswer: "nonSsh",
        peerAnswerShape: "http",
        peerAnswerExcerpt: excerpt,
      },
    },
  });
  app.render(createElement(ConsoleInviterScreen));
  await reachReviewCreate();
  await openFormForProbe();
  await page
    .getByRole("button", { name: "Read fingerprint from server" })
    .click();
  await expect
    .poll(() => document.querySelector(`.${styles.peerBytes}`))
    .not.toBeNull();
  await flushPendingUpdates();
  return document.querySelector(`.${styles.peerBytes}`) as HTMLTextAreaElement;
}

/** The teardown the afterEach performs, run mid-test, so one test can drive the
 * whole flow a second time against a different stubbed answer. */
async function resetMountedScreen(): Promise<void> {
  await flushPendingUpdates();
  app.unmount();
  window.localStorage.clear();
  vi.unstubAllGlobals();
}

// The markers the probe's regions are resolved from. A region derived by
// walking up from something inside it -- the alert, say -- moves whenever the
// markup around it is reshaped, so an assertion over that region would quietly
// cover less DOM and keep passing.
const PROBE_RESULT_MARKER = "probe-result";
const PROBE_ANNOUNCEMENT_MARKER = "probe-announcement";

/** The probe's whole visible result: the trigger, the outcome surface, and the
 * peer-bytes field when there is one. Resolved through the page locator, which
 * throws on an absent or duplicated marker: a region resolved that way is not
 * the region the assertion over it means, so it stops rather than scanning
 * whatever else the document offers. */
function probeResult(): HTMLElement {
  return page.getByTestId(PROBE_RESULT_MARKER).element() as HTMLElement;
}

/** The probe's one announcing channel: the stable polite region mounted in every
 * phase, first in the result. Resolved through the page locator (see
 * {@link probeResult}). */
function probeAnnouncement(): HTMLElement {
  return page.getByTestId(PROBE_ANNOUNCEMENT_MARKER).element() as HTMLElement;
}

/** The whole of what the announcing region says in each phase that produces an
 * outcome. Mirrored from the form's own copy rather than imported from it, so
 * the containment clause -- the region holds a fixed first-party sentence and
 * nothing else -- is measured against a literal that a copy change has to be
 * made against, instead of against whatever the form now says. */
const ANNOUNCED_SENTENCE = {
  probing: "Reading the fingerprint from the server...",
  presented:
    "The server presented a fingerprint. Compare it with the value whoever " +
    "runs the server published.",
  unreachable:
    "Reading the fingerprint failed. Could not reach the server to read its " +
    "fingerprint. Check the address and that the server is reachable. You can " +
    "still paste the fingerprint above.",
  httpAnswer:
    "Reading the fingerprint failed. Something answered that port with an " +
    "HTTP response rather than an SSH identification string - most likely a " +
    "web server, or a proxy or gateway intercepting the port. Check that the " +
    "address and port name the SFTP service, and that no proxy stands in " +
    "front of them. An SSH server with a long banner, or one that identifies " +
    "itself late, reads this way too. The first bytes it sent are shown " +
    "below. You can still paste the fingerprint above.",
  refused:
    "Reading the fingerprint failed. The console refused the server address " +
    "or port. You can still paste the fingerprint above.",
} as const;

/** Assert the announcing region holds exactly `content` and nothing else: the
 * whole of its text, and no element child to hold what a text sweep would miss
 * -- a control's value is a property rather than text content, so a region whose
 * text matches can still hold something unread by that comparison alone. */
function expectRegionHoldsOnly(region: Element, content: string): void {
  expect(region.textContent).toBe(content);
  expect(region.childElementCount).toBe(0);
}

/** Wait until the announcing region holds `sentence` and nothing besides. The
 * region's text is deferred one commit past the phase that produces it, so the
 * visible outcome reaching the screen does not mean the region has caught up --
 * a read taken on that cue can still find the in-flight sentence, or nothing at
 * all. Retrying on the region's own text is what makes the read terminal. */
async function expectAnnounced(sentence: string): Promise<void> {
  await expect.poll(() => probeAnnouncement().textContent).toBe(sentence);
  expectRegionHoldsOnly(probeAnnouncement(), sentence);
}

/**
 * ARIA's global states and properties, matching the WAI-ARIA 1.2
 * Recommendation's Global States and Properties section, checked 2026-08-27.
 * Presentational-role-conflict resolution ignores `role="presentation"` on an
 * element holding one of these, not any other `aria-*` attribute -- the
 * assumption the check below rests on. A list that falls behind the
 * vocabulary under-counts without failing loud.
 */
const ARIA_GLOBAL_ATTRIBUTES = new Set([
  "aria-atomic",
  "aria-busy",
  "aria-controls",
  "aria-current",
  "aria-describedby",
  "aria-details",
  "aria-disabled",
  "aria-dropeffect",
  "aria-errormessage",
  "aria-flowto",
  "aria-grabbed",
  "aria-haspopup",
  "aria-hidden",
  "aria-invalid",
  "aria-keyshortcuts",
  "aria-label",
  "aria-labelledby",
  "aria-live",
  "aria-owns",
  "aria-relevant",
  "aria-roledescription",
]);

/** The {@link ARIA_GLOBAL_ATTRIBUTES} `element` holds. */
function globalAriaAttributesOf(element: Element): Array<string> {
  return Array.from(element.attributes)
    .map((attribute) => attribute.name)
    .filter((name) => ARIA_GLOBAL_ATTRIBUTES.has(name));
}

/** Everything an assistive technology reads out of a live region: its text, plus
 * the value of any form control inside it -- a control's value is a property,
 * not text content, so a text-only sweep would call a region holding one empty.
 * Written as a property of the region rather than of today's markup, so it still
 * measures the announced run if the peer's bytes are ever rendered another way. */
function announcedTextOf(region: Element): string {
  const values = Array.from(region.querySelectorAll("input, textarea"))
    .map((control) => (control as HTMLInputElement | HTMLTextAreaElement).value)
    .join(" ");
  return `${region.textContent} ${values}`;
}

/** Every text node under `root`, in document order. */
function textNodesOf(root: Node): Array<Text> {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const nodes: Array<Text> = [];
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode())
    nodes.push(node as Text);
  return nodes;
}

/** The console's own text that follows the peer's bytes within the probe
 * result: what terminality requires to be empty. The scanned region is the
 * marked result root, so what is covered is fixed by that marker and not by how
 * deeply the alert and the field happen to be nested inside it. */
function firstPartyTextAfterPeerBytes(peerBytes: Element): Array<string> {
  const result = probeResult();
  expect(result.contains(peerBytes)).toBe(true);
  return textNodesOf(result)
    .filter(
      (node) =>
        node.textContent.trim() !== "" &&
        !peerBytes.contains(node) &&
        (peerBytes.compareDocumentPosition(node) &
          Node.DOCUMENT_POSITION_FOLLOWING) !==
          0,
    )
    .map((node) => node.textContent);
}

/** Open the form and fill host + username only, leaving the fingerprint EMPTY so
 * the host-key probe can fill it. */
async function openFormForProbe() {
  await page.getByRole("button", { name: "Set up connection" }).click();
  await userEvent.fill(
    page.getByLabelText("SFTP server address"),
    "sftp.partner.example",
  );
  await userEvent.fill(page.getByLabelText("Username"), "linkage");
}

describe("console SFTP connection authoring", () => {
  test("the empty state offers authoring and blocks Create until a connection lands", async () => {
    stubJobApi();
    app.render(createElement(ConsoleInviterScreen));
    await reachReviewCreate();
    // Unconfigured SFTP is the default; the card invites authoring rather than
    // silently degrading to save-a-file.
    await expect
      .element(
        page.getByText("No SFTP connection set up for this exchange yet"),
      )
      .toBeInTheDocument();
    await expect
      .element(
        page.getByRole("button", { name: "Create invitation", exact: true }),
      )
      .toBeDisabled();
  });

  test("a typed sftp:// prefix stays in the host field", async () => {
    stubJobApi();
    app.render(createElement(ConsoleInviterScreen));
    await reachReviewCreate();
    await page.getByRole("button", { name: "Set up connection" }).click();
    const host = page.getByLabelText("SFTP server address");
    await userEvent.type(host, "sftp://");
    await expect.element(host).toHaveValue("sftp://");
    await expect
      .element(page.getByText(UNREADABLE_HOST_PASTE))
      .not.toBeInTheDocument();
  });

  test("an unreadable pasted address empties the host field and says why at once", async () => {
    stubJobApi();
    app.render(createElement(ConsoleInviterScreen));
    await reachReviewCreate();
    await page.getByRole("button", { name: "Set up connection" }).click();
    const host = page.getByLabelText("SFTP server address");
    expect(pasteText(host.element(), "sftp://u:se@cret@host/a?b")).toBe(false);
    await expect.element(host).toHaveValue("");
    await expect
      .element(page.getByText(UNREADABLE_HOST_PASTE))
      .toBeInTheDocument();
  });

  test("a password in a pasted address is left out of every field", async () => {
    stubJobApi();
    app.render(createElement(ConsoleInviterScreen));
    await reachReviewCreate();
    await page.getByRole("button", { name: "Set up connection" }).click();
    const host = page.getByLabelText("SFTP server address");
    pasteText(host.element(), "sftp://ana:hunter2@sftp.example.org:2222/drop");
    await expect.element(host).toHaveValue("sftp.example.org");
    await expect.element(page.getByLabelText("Username")).toHaveValue("ana");
    await expect
      .element(page.getByLabelText("Folder", { exact: true }))
      .toHaveValue("/drop");
    expect(shownAndHeldText()).not.toContain("hunter2");

    pasteText(host.element(), "sftp://ana:22/hunter2@sftp.example.org");
    await expect.element(host).toHaveValue("");
    expect(shownAndHeldText()).not.toContain("hunter2");
  });

  test("a port that is not decimal digits is refused, and is not read from", async () => {
    stubJobApi();
    app.render(createElement(ConsoleInviterScreen));
    await reachReviewCreate();
    await openAndFillForm();
    await userEvent.fill(
      page.getByLabelText("File reference"),
      "@/run/secrets/partner-key",
    );
    await page.getByRole("button", { name: "Advanced", exact: true }).click();
    await userEvent.fill(page.getByLabelText("Port"), "1e1");
    await expect
      .element(
        page.getByRole("button", { name: "Read fingerprint from server" }),
      )
      .toBeDisabled();
    await page.getByRole("button", { name: "Save connection" }).click();
    await expect
      .element(page.getByText("Enter a port number between 1 and 65535."))
      .toBeVisible();
  });

  test("Save marks every field to correct and focuses the first, and typing raises no new error", async () => {
    stubJobApi();
    app.render(createElement(ConsoleInviterScreen));
    await reachReviewCreate();
    await page.getByRole("button", { name: "Set up connection" }).click();
    const host = page.getByLabelText("SFTP server address");
    const username = page.getByLabelText("Username");
    const port = page.getByLabelText("Port");
    const advanced = page.getByRole("button", {
      name: /^(Advanced|Hide advanced)$/,
    });
    const save = page.getByRole("button", { name: "Save connection" });
    await advanced.click();
    await userEvent.fill(port, "0");
    await advanced.click();
    await expect.element(advanced).toHaveAttribute("aria-expanded", "false");

    await save.click();
    await expect.element(host).toHaveFocus();
    await expect
      .element(host)
      .toHaveAccessibleDescription(
        expect.stringContaining("Enter the SFTP server address."),
      );
    // An alert beside it would cut off the field the focus reads.
    expect(page.getByRole("alert").query()).toBeNull();
    for (const field of [
      host,
      username,
      port,
      page.getByLabelText("Server fingerprint"),
    ])
      await expect.element(field).toBeInvalid();
    await expect.element(advanced).toHaveAttribute("aria-expanded", "true");
    await expect
      .element(page.getByText("Enter a port number between 1 and 65535."))
      .toBeVisible();

    pasteText(host.element(), "sftp://u:se@cret@host/a?b");
    await expect
      .element(page.getByRole("alert"))
      .toHaveTextContent(UNREADABLE_HOST_PASTE);

    await userEvent.fill(host, "sftp://");
    await expect.element(host).not.toBeInvalid();
    await expect.element(username).toBeInvalid();
    await userEvent.fill(host, "sftp.partner.example");
    await save.click();
    await expect.element(username).toHaveFocus();
  });

  test("separate folders are not saved until the folder to write to is entered", async () => {
    const api = stubJobApi();
    const saves = () =>
      api.captured.filter(
        (request) =>
          request.url === "/api/jobs/sftp" && request.method === "PUT",
      );
    app.render(createElement(ConsoleInviterScreen));
    await reachReviewCreate();
    await openAndFillForm();
    await userEvent.fill(
      page.getByLabelText("File reference"),
      "@/run/secrets/partner-key",
    );
    await userEvent.fill(
      page.getByLabelText("Folder", { exact: true }),
      "/exchange",
    );
    const save = page.getByRole("button", { name: "Save connection" });
    const missing = page.getByText(SPLIT_DIRECTORY_OUTBOUND_REQUIREMENT);

    await page.getByRole("button", { name: "Use separate folders" }).click();
    await expect
      .element(
        page.getByText("Alcove then keeps every exchange file on the server."),
      )
      .toBeInTheDocument();
    await save.click();
    await expect.element(missing).toBeVisible();
    expect(saves()).toHaveLength(0);

    await page.getByRole("button", { name: "Use one folder" }).click();
    await expect.element(missing).not.toBeInTheDocument();
    await save.click();
    await expect.element(page.getByText("Ready to try")).toBeInTheDocument();
    expect(saves()).toHaveLength(1);
    const body = JSON.parse(saves()[0].body ?? "{}") as Record<string, unknown>;
    expect(body.path).toBe("/exchange");
    expect(body.outboundPath).toBeUndefined();
  });

  test("authors a connection from a picked secrets file, then runs it here", async () => {
    const api = stubJobApi();
    app.render(createElement(ConsoleInviterScreen));
    await reachReviewCreate();
    await openAndFillForm();

    // Browse the secrets mount and pick the credential file.
    await page.getByRole("button", { name: "Choose credential file" }).click();
    await page.getByRole("button", { name: "Use partner-password" }).click();
    // The picked file is shown as a relative locator, never an absolute path.
    await expect
      .element(page.getByText("secrets / partner-password"))
      .toBeInTheDocument();

    await page.getByRole("button", { name: "Save connection" }).click();

    // The PUT held a mountRef locator -- no credential value, no absolute path.
    const put = api.captured.find(
      (request) => request.url === "/api/jobs/sftp" && request.method === "PUT",
    );
    expect(put).toBeDefined();
    const body = JSON.parse(put?.body ?? "{}") as Record<string, unknown>;
    expect(body.host).toBe("sftp.partner.example");
    expect(body.username).toBe("linkage");
    expect(body.hostKeyFingerprint).toBe(FINGERPRINT);
    expect(body.credential).toEqual({
      kind: "mountRef",
      mount: "secrets",
      subPath: ["partner-password"],
      credType: "password",
    });
    expect(put?.body).not.toContain("/run/");

    // The card flips to the authored, "Ready to try" state (not "connected").
    await expect.element(page.getByText("Ready to try")).toBeInTheDocument();
    await expect
      .element(page.getByText("not verified until the exchange runs"))
      .toBeInTheDocument();

    // Create now mints an invitation whose endpoint is the authored locator.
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
    expect(token.connectionEndpoint).toEqual({
      channel: "sftp",
      host: "sftp.partner.example",
    });
  });

  test("authors from the de-emphasized paste-the-value fallback", async () => {
    const api = stubJobApi();
    app.render(createElement(ConsoleInviterScreen));
    await reachReviewCreate();
    await openAndFillForm();

    // The paste field is a de-emphasized fallback, revealed on demand.
    await page
      .getByRole("button", { name: "Or paste the value instead" })
      .click();
    await userEvent.fill(
      page.getByLabelText("Paste value"),
      "s3cret-pasted-password",
    );
    await page.getByRole("button", { name: "Save connection" }).click();

    // The PUT held a raw credential -- the value, tagged with the auth method.
    const put = api.captured.find(
      (request) => request.url === "/api/jobs/sftp" && request.method === "PUT",
    );
    expect(put).toBeDefined();
    const body = JSON.parse(put?.body ?? "{}") as Record<string, unknown>;
    expect(body.credential).toEqual({
      kind: "raw",
      value: "s3cret-pasted-password",
      credType: "password",
    });

    // The card flips to the authored state (the form, and its paste field, unmount).
    await expect.element(page.getByText("Ready to try")).toBeInTheDocument();
    expect(page.getByLabelText("Paste value").query()).toBeNull();

    // The pasted value is never written to browser storage.
    for (let i = 0; i < window.localStorage.length; i++) {
      const key = window.localStorage.key(i)!;
      expect(window.localStorage.getItem(key)).not.toContain(
        "s3cret-pasted-password",
      );
    }
  });

  test.each([true, false])(
    "pasting warns of a container that takes the secret with it only where it does: %s",
    async (endsWithContainer) => {
      stubJobApi({
        sftp: {
          configured: false,
          ...(endsWithContainer
            ? { pastedCredentialEndsWithContainer: true }
            : {}),
        },
      });
      app.render(createElement(ConsoleInviterScreen));
      await reachReviewCreate();
      await openAndFillForm();
      const warning = page.getByText(
        "choose a credential file in a mounted folder instead",
      );
      expect(warning.query()).toBeNull();
      await page
        .getByRole("button", { name: "Or paste the value instead" })
        .click();
      await expect.element(page.getByLabelText("Paste value")).toBeVisible();
      if (endsWithContainer) await expect.element(warning).toBeVisible();
      else expect(warning.query()).toBeNull();
      // It is a warning: the value is still taken.
      await userEvent.fill(page.getByLabelText("Paste value"), "pasted");
      await page.getByRole("button", { name: "Save connection" }).click();
      await expect.element(page.getByText("Ready to try")).toBeInTheDocument();
    },
  );

  test("a collapsed paste keeps an armed value visible with a Clear control", async () => {
    stubJobApi();
    app.render(createElement(ConsoleInviterScreen));
    await reachReviewCreate();
    await openAndFillForm();

    await page
      .getByRole("button", { name: "Or paste the value instead" })
      .click();
    await userEvent.fill(page.getByLabelText("Paste value"), "armed-secret");
    // Collapse the fallback: the armed value must stay visible, not read as empty.
    await page
      .getByRole("button", { name: "Hide paste-the-value fallback" })
      .click();
    await expect
      .element(page.getByText("A pasted value is set."))
      .toBeInTheDocument();
    await expect
      .element(page.getByRole("button", { name: "Edit pasted value" }))
      .toBeInTheDocument();

    // Clear removes the armed value; the indicator and edit affordance go away.
    await page.getByRole("button", { name: "Clear" }).click();
    expect(page.getByText("A pasted value is set.").query()).toBeNull();
    await expect
      .element(page.getByRole("button", { name: "Or paste the value instead" }))
      .toBeInTheDocument();
  });

  test("an emptied paste shows its own message at the paste field", async () => {
    const api = stubJobApi();
    app.render(createElement(ConsoleInviterScreen));
    await reachReviewCreate();
    await openAndFillForm();

    await page
      .getByRole("button", { name: "Or paste the value instead" })
      .click();
    // Type then empty the paste field: an opened-but-empty paste is the active
    // source, so its dedicated message is reachable rather than one on the file field.
    await userEvent.fill(page.getByLabelText("Paste value"), "temp");
    await userEvent.clear(page.getByLabelText("Paste value"));
    await page.getByRole("button", { name: "Save connection" }).click();
    await expect
      .element(
        page.getByText(
          "Enter the pasted credential value, or choose a file instead.",
        ),
      )
      .toBeInTheDocument();
    // The blocking error kept the request from being sent.
    expect(
      api.captured.some(
        (request) =>
          request.url === "/api/jobs/sftp" && request.method === "PUT",
      ),
    ).toBe(false);
  });

  test("scopes the never-uploaded note to the file reference, not the paste", async () => {
    stubJobApi();
    app.render(createElement(ConsoleInviterScreen));
    await reachReviewCreate();
    await openAndFillForm();
    // The file-reference note scopes the never-uploaded claim to the file itself.
    await expect
      .element(page.getByText("the file itself is never uploaded"))
      .toBeInTheDocument();
    // The paste fallback openly states it writes to a file on the console.
    await page
      .getByRole("button", { name: "Or paste the value instead" })
      .click();
    await expect
      .element(
        page.getByText("written to a file on this console", { exact: false }),
      )
      .toBeInTheDocument();
  });

  test("authors from a typed @path override", async () => {
    const api = stubJobApi();
    app.render(createElement(ConsoleInviterScreen));
    await reachReviewCreate();
    await openAndFillForm();
    await userEvent.fill(
      page.getByLabelText("File reference"),
      "@/run/secrets/partner-key",
    );
    await page.getByRole("button", { name: "Save connection" }).click();

    const put = api.captured.find(
      (request) => request.url === "/api/jobs/sftp" && request.method === "PUT",
    );
    const body = JSON.parse(put?.body ?? "{}") as Record<string, unknown>;
    expect(body.credential).toEqual({
      kind: "ref",
      ref: "@/run/secrets/partner-key",
      credType: "password",
    });
  });

  test("a private key's passphrase is chosen or pasted as the key is", async () => {
    const api = stubJobApi();
    app.render(createElement(ConsoleInviterScreen));
    await reachReviewCreate();
    await openAndFillForm();
    const passphrase = page.getByRole("group", { name: "Key passphrase" });
    expect(passphrase.query()).toBeNull();
    await userEvent.fill(
      page.getByLabelText("File reference"),
      "@/run/secrets/partner-key",
    );
    await page.getByRole("radio", { name: "Private key" }).click();

    await passphrase
      .getByRole("button", { name: "Choose credential file" })
      .click();
    await passphrase
      .getByRole("button", { name: "Use partner-password" })
      .click();
    await expect
      .element(passphrase.getByText("secrets / partner-password"))
      .toBeInTheDocument();
    // Only the passphrase took the file.
    await expect
      .element(page.getByLabelText("File reference").first())
      .toHaveValue("@/run/secrets/partner-key");
    await page.getByRole("button", { name: "Save connection" }).click();
    await expect.element(page.getByText("Ready to try")).toBeInTheDocument();

    const passphrasesSent = () =>
      api.captured
        .filter(
          (request) =>
            request.url === "/api/jobs/sftp" && request.method === "PUT",
        )
        .map(
          (request) =>
            (JSON.parse(request.body ?? "{}") as Record<string, unknown>)
              .privateKeyPassphrase,
        );
    expect(passphrasesSent()).toEqual([
      { kind: "mountRef", mount: "secrets", subPath: ["partner-password"] },
    ]);

    await resetMountedScreen();
    const second = stubJobApi();
    app.render(createElement(ConsoleInviterScreen));
    await reachReviewCreate();
    await openAndFillForm();
    await userEvent.fill(
      page.getByLabelText("File reference"),
      "@/run/secrets/partner-key",
    );
    await page.getByRole("radio", { name: "Private key" }).click();
    await passphrase
      .getByRole("button", { name: "Or paste the value instead" })
      .click();
    const save = page.getByRole("button", { name: "Save connection" });
    await save.click();
    await expect
      .element(passphrase.getByText(EMPTY_PASSPHRASE_PASTE))
      .toBeVisible();
    await userEvent.fill(
      passphrase.getByLabelText("Paste value"),
      "placeholder phrase",
    );
    await save.click();
    await expect.element(page.getByText("Ready to try")).toBeInTheDocument();
    const put = second.captured.find(
      (request) => request.url === "/api/jobs/sftp" && request.method === "PUT",
    );
    expect(JSON.parse(put?.body ?? "{}")).toMatchObject({
      privateKeyPassphrase: { kind: "raw", value: "placeholder phrase" },
    });
  });

  test("a chosen passphrase stays on screen under a password, with what to do about it", async () => {
    const api = stubJobApi();
    app.render(createElement(ConsoleInviterScreen));
    await reachReviewCreate();
    await openAndFillForm();
    await userEvent.fill(
      page.getByLabelText("File reference"),
      "@/run/secrets/partner-key",
    );
    await page.getByRole("radio", { name: "Private key" }).click();
    const passphrase = page.getByRole("group", { name: "Key passphrase" });
    await passphrase
      .getByRole("button", { name: "Choose credential file" })
      .click();
    await passphrase
      .getByRole("button", { name: "Use partner-password" })
      .click();
    await page.getByRole("radio", { name: "Password" }).click();
    await page.getByRole("button", { name: "Save connection" }).click();
    await expect
      .element(
        passphrase.getByRole("group", {
          name: PASSPHRASE_REQUIRES_PRIVATE_KEY,
        }),
      )
      .toHaveFocus();
    expect(page.getByRole("alert").query()).toBeNull();
    await expect
      .element(
        passphrase.getByRole("button", { name: "Choose a different file" }),
      )
      .toHaveAccessibleDescription(PASSPHRASE_REQUIRES_PRIVATE_KEY);
    expect(api.captured.some((request) => request.method === "PUT")).toBe(
      false,
    );
    await passphrase.getByRole("button", { name: "Clear" }).click();
    await expect.element(passphrase).not.toBeInTheDocument();
  });

  test("a collapsed pasted passphrase under a password describes the button that edits it", async () => {
    stubJobApi();
    app.render(createElement(ConsoleInviterScreen));
    await reachReviewCreate();
    await openAndFillForm();
    await userEvent.fill(
      page.getByLabelText("File reference"),
      "@/run/secrets/partner-key",
    );
    await page.getByRole("radio", { name: "Private key" }).click();
    const passphrase = page.getByRole("group", { name: "Key passphrase" });
    await passphrase
      .getByRole("button", { name: "Or paste the value instead" })
      .click();
    await userEvent.fill(
      passphrase.getByLabelText("Paste value"),
      "placeholder phrase",
    );
    await passphrase
      .getByRole("button", { name: "Hide paste-the-value fallback" })
      .click();
    await page.getByRole("radio", { name: "Password" }).click();
    await page.getByRole("button", { name: "Save connection" }).click();
    await expect
      .element(passphrase.getByRole("button", { name: "Edit pasted value" }))
      .toHaveAccessibleDescription(PASSPHRASE_REQUIRES_PRIVATE_KEY);
  });

  test("a signing fingerprint is caught before any PUT", async () => {
    const api = stubJobApi();
    app.render(createElement(ConsoleInviterScreen));
    await reachReviewCreate();
    await page.getByRole("button", { name: "Set up connection" }).click();
    await userEvent.fill(
      page.getByLabelText("SFTP server address"),
      "sftp.partner.example",
    );
    await userEvent.fill(page.getByLabelText("Username"), "linkage");
    // A 43-char base64url value with no SHA256: prefix is a signing fingerprint.
    await userEvent.fill(
      page.getByLabelText("Server fingerprint"),
      "A".repeat(43),
    );
    await page.getByRole("button", { name: "Save connection" }).click();
    await expect
      .element(
        page.getByText("This looks like a signing fingerprint", {
          exact: false,
        }),
      )
      .toBeInTheDocument();
    expect(
      api.captured.some(
        (request) =>
          request.url === "/api/jobs/sftp" && request.method === "PUT",
      ),
    ).toBe(false);
  });

  test("revealing the add form focuses the first field, with no edit note", async () => {
    stubJobApi();
    app.render(createElement(ConsoleInviterScreen));
    await reachReviewCreate();
    await page.getByRole("button", { name: "Set up connection" }).click();
    await expect
      .element(page.getByLabelText("SFTP server address"))
      .toHaveFocus();
    // The re-enter note is for the edit case only, not a fresh add.
    expect(
      page.getByText("method and credential again", { exact: false }).query(),
    ).toBeNull();
  });

  const SAVED_CONNECTION = {
    configured: true,
    host: "sftp.example.gov",
    port: 2222,
    username: "linkage",
    hostKeyFingerprint: FINGERPRINT,
  };

  test("editing an authored connection asks for the credential alone", async () => {
    const api = stubJobApi({ sftp: SAVED_CONNECTION });
    app.render(createElement(ConsoleInviterScreen));
    await reachReviewCreate();
    await page.getByRole("button", { name: "Edit connection" }).click();
    await expect
      .element(page.getByText("method and credential again", { exact: false }))
      .toBeInTheDocument();
    await expect
      .element(page.getByLabelText("Username"))
      .toHaveValue("linkage");
    await expect
      .element(page.getByLabelText("Server fingerprint"))
      .toHaveValue(FINGERPRINT);

    await userEvent.fill(
      page.getByLabelText("File reference"),
      "@/run/secrets/partner-key",
    );
    await page.getByRole("button", { name: "Save connection" }).click();
    await vi.waitFor(() =>
      expect(
        api.captured
          .filter(
            ({ url, method }) => url === "/api/jobs/sftp" && method === "PUT",
          )
          .map(({ body }) => JSON.parse(body ?? "{}") as unknown),
      ).toEqual([
        expect.objectContaining({
          host: "sftp.example.gov",
          port: 2222,
          username: "linkage",
          hostKeyFingerprint: FINGERPRINT,
        }),
      ]),
    );
  });

  test("another server address removes the saved fingerprint and says so, and the first address brings it back", async () => {
    const api = stubJobApi({ sftp: SAVED_CONNECTION });
    app.render(createElement(ConsoleInviterScreen));
    await reachReviewCreate();
    await page.getByRole("button", { name: "Edit connection" }).click();
    const address = page.getByLabelText("SFTP server address");
    const fingerprint = page.getByLabelText("Server fingerprint");
    const announcement = page.getByTestId("fingerprint-removed-announcement");
    await expect.element(fingerprint).toHaveValue(FINGERPRINT);
    await expect.element(announcement).toBeEmptyDOMElement();

    await userEvent.fill(address, "sftp.other.example");
    await expect.element(fingerprint).toHaveValue("");
    await expect
      .element(announcement)
      .toMatchTextContent(FINGERPRINT_OF_ANOTHER_SERVER);
    // Said once for the reader and once for the screen.
    expect(
      app.container.textContent.split(FINGERPRINT_OF_ANOTHER_SERVER),
    ).toHaveLength(3);

    await userEvent.fill(
      page.getByLabelText("File reference"),
      "@/run/secrets/partner-key",
    );
    await page.getByRole("button", { name: "Save connection" }).click();
    await expect.element(fingerprint).toHaveFocus();
    expect(api.captured.some(({ method }) => method === "PUT")).toBe(false);

    await userEvent.fill(address, "sftp.example.gov");
    await expect.element(fingerprint).toHaveValue(FINGERPRINT);
    await expect.element(announcement).toBeEmptyDOMElement();
  });

  test("a saved fingerprint the operator deleted stays deleted when they return to the saved port", async () => {
    const second = PROBE_FINGERPRINT;
    stubJobApi({
      sftp: { ...SAVED_CONNECTION, hostKeyFingerprint: [FINGERPRINT, second] },
    });
    app.render(createElement(ConsoleInviterScreen));
    await reachReviewCreate();
    await page.getByRole("button", { name: "Edit connection" }).click();
    const port = page.getByLabelText("Port");
    const fingerprint = page.getByLabelText("Server fingerprint");
    const announcement = page.getByTestId("fingerprint-removed-announcement");
    await expect.element(fingerprint).toHaveValue(`${FINGERPRINT}, ${second}`);

    await userEvent.fill(fingerprint, second);
    await userEvent.fill(port, "2200");
    await expect.element(fingerprint).toHaveValue("");
    await expect
      .element(announcement)
      .toMatchTextContent(FINGERPRINT_OF_ANOTHER_SERVER);
    await userEvent.fill(port, "2222");
    await expect.element(fingerprint).toHaveValue(second);
    await expect.element(announcement).toBeEmptyDOMElement();
  });

  test("an exchange runs a connection a quick exchange refuses, so it stays ready", async () => {
    stubJobApi({
      sftp: {
        configured: true,
        host: "sftp.example.gov",
        path: "/exchange/../in",
        zeroSetupRefusal: "sftp-url-directory",
      },
    });
    app.render(createElement(ConsoleInviterScreen));
    await reachReviewCreate();
    await expect.element(page.getByText("Ready to try")).toBeInTheDocument();
    expect(page.getByText("Needs a change").query()).toBeNull();
  });

  test("an invalid port under collapsed Advanced shows on Save", async () => {
    stubJobApi();
    app.render(createElement(ConsoleInviterScreen));
    await reachReviewCreate();
    await openAndFillForm();
    // Open Advanced, enter an out-of-range port, then collapse it again.
    await page.getByRole("button", { name: "Advanced" }).click();
    await userEvent.fill(page.getByLabelText("Port"), "70000");
    await page.getByRole("button", { name: "Hide advanced" }).click();
    await page.getByRole("button", { name: "Save connection" }).click();
    // Save reopens Advanced so the blocking port error is visible.
    await expect
      .element(page.getByText("Enter a port number between 1 and 65535"))
      .toBeVisible();
  });

  test("Save focuses a port that alone is wrong under collapsed Advanced", async () => {
    stubJobApi();
    app.render(createElement(ConsoleInviterScreen));
    await reachReviewCreate();
    await openAndFillForm();
    await userEvent.fill(
      page.getByLabelText("File reference"),
      "@/run/secrets/partner-key",
    );
    const port = page.getByLabelText("Port");
    await page.getByRole("button", { name: "Advanced", exact: true }).click();
    await userEvent.fill(port, "70000");
    await page.getByRole("button", { name: "Hide advanced" }).click();
    await expect.element(port).not.toBeVisible();

    await page.getByRole("button", { name: "Save connection" }).click();
    await expect.element(port).toHaveFocus();
    await expect
      .element(page.getByText("Enter a port number between 1 and 65535."))
      .toBeVisible();
  });

  test("with no secrets directory, the picker browses the working folder", async () => {
    const api = stubJobApi({ noSecretsMount: true });
    app.render(createElement(ConsoleInviterScreen));
    await reachReviewCreate();
    await openAndFillForm();
    await page.getByRole("button", { name: "Choose credential file" }).click();
    await expect
      .element(
        page.getByText("This console has no separate secrets folder", {
          exact: false,
        }),
      )
      .toBeInTheDocument();
    await page.getByRole("button", { name: "Use sftp-password.txt" }).click();
    await expect
      .element(page.getByText("your folder / sftp-password.txt"))
      .toBeInTheDocument();
    await page.getByRole("button", { name: "Save connection" }).click();
    const put = api.captured.find(
      (request) => request.url === "/api/jobs/sftp" && request.method === "PUT",
    );
    expect(JSON.parse(put?.body ?? "{}").credential).toEqual({
      kind: "mountRef",
      mount: "folder",
      subPath: ["sftp-password.txt"],
      credType: "password",
    });
  });

  test("a credential warning renders below the authored connection", async () => {
    stubJobApi({
      putWarnings: [
        "The password credential file is inside the job data root, the folder " +
          "Alcove writes the exchange's working files and results into.",
      ],
    });
    app.render(createElement(ConsoleInviterScreen));
    await reachReviewCreate();
    await openAndFillForm();
    await userEvent.fill(
      page.getByLabelText("File reference"),
      "@/data/partner-key",
    );
    await page.getByRole("button", { name: "Save connection" }).click();
    // The connection is authored (it runs), and the non-blocking warning shows.
    await expect
      .element(page.getByText("Credential file location").last())
      .toBeVisible();
    await expect
      .element(page.getByText("inside the job data root", { exact: false }))
      .toBeInTheDocument();
    // The save's own announcement points at the warning, and the Alert holding
    // it has no live role that would voice the whole body a second time.
    await expect
      .element(
        page.getByText(
          'The connection was saved. Read the warning "Credential file location" below.',
        ),
      )
      .toHaveRole("status");
    expect(
      page.getByTestId("credential-warnings-announcement").element(),
    ).toHaveTextContent("");
    expect(
      page
        .getByText("inside the job data root", { exact: false })
        .element()
        .closest('[role="alert"], [role="status"]'),
    ).toBeNull();
  });

  test("a 413 shows the too-large message, not the reachability one", async () => {
    stubJobApi({ putStatus: 413 });
    app.render(createElement(ConsoleInviterScreen));
    await reachReviewCreate();
    await openAndFillForm();
    await userEvent.fill(
      page.getByLabelText("File reference"),
      "@/run/secrets/partner-key",
    );
    await page.getByRole("button", { name: "Save connection" }).click();
    await expect
      .element(page.getByText("The connection details are too large."))
      .toBeInTheDocument();
  });

  test("probe-to-fill reads the fingerprint, fills the field, and Save PUTs it", async () => {
    const api = stubJobApi();
    app.render(createElement(ConsoleInviterScreen));
    await reachReviewCreate();
    await openFormForProbe();

    // Read fingerprint from server; the presented result appears with the
    // comparison framing and, on the exchange path, the reconciliation note (no
    // out-of-band checkbox).
    await page
      .getByRole("button", { name: "Read fingerprint from server" })
      .click();
    await expect
      .element(page.getByText("The server presented this fingerprint"))
      .toBeInTheDocument();
    await expect.element(page.getByText(PROBE_FINGERPRINT)).toBeInTheDocument();
    await expect
      .element(page.getByText("warn on a mismatch", { exact: false }))
      .toBeInTheDocument();
    // The exchange ceremony has NO out-of-band affirmation checkbox; the
    // credential form's keyboard-interactive checkbox renders on a
    // password-method form, so absence is asserted by name.
    expect(
      page
        .getByRole("checkbox", {
          name: "I checked this fingerprint against a source other than this connection",
        })
        .query(),
    ).toBeNull();

    await page.getByRole("button", { name: "Use this fingerprint" }).click();
    // The field now holds the probed value (comparison, then fill).
    await expect
      .element(page.getByLabelText("Server fingerprint"))
      .toHaveValue(PROBE_FINGERPRINT);

    await userEvent.fill(
      page.getByLabelText("File reference"),
      "@/run/secrets/partner-key",
    );
    await page.getByRole("button", { name: "Save connection" }).click();
    const put = api.captured.find(
      (request) => request.url === "/api/jobs/sftp" && request.method === "PUT",
    );
    const body = JSON.parse(put?.body ?? "{}") as Record<string, unknown>;
    expect(body.hostKeyFingerprint).toBe(PROBE_FINGERPRINT);
  });

  test("a probe error keeps paste usable", async () => {
    const api = stubJobApi({
      probe: { status: 200, body: { status: "unreachable" } },
    });
    app.render(createElement(ConsoleInviterScreen));
    await reachReviewCreate();
    await openFormForProbe();

    await page
      .getByRole("button", { name: "Read fingerprint from server" })
      .click();
    await expect
      .element(page.getByText("Could not read the fingerprint"))
      .toBeInTheDocument();
    // Nothing to attribute: an undiagnosed failure grows no peer-bytes field, so
    // the whole result is first-party and the recovery step is in it.
    const firstPartyOnly = probeResult();
    expect(firstPartyOnly.textContent).toContain(
      "You can still paste the fingerprint above.",
    );
    expect(document.querySelector(`.${styles.peerBytes}`)).toBeNull();
    // Paste stays primary: the operator types the fingerprint and saves.
    await userEvent.fill(
      page.getByLabelText("Server fingerprint"),
      FINGERPRINT,
    );
    await userEvent.fill(
      page.getByLabelText("File reference"),
      "@/run/secrets/partner-key",
    );
    await page.getByRole("button", { name: "Save connection" }).click();
    const put = api.captured.find(
      (request) => request.url === "/api/jobs/sftp" && request.method === "PUT",
    );
    const body = JSON.parse(put?.body ?? "{}") as Record<string, unknown>;
    expect(body.hostKeyFingerprint).toBe(FINGERPRINT);
  });

  test("the trigger keeps the focus while the probe runs and after a failure", async () => {
    const gate = createProbeGate();
    const api = stubJobApi({
      probe: { status: 200, body: { status: "unreachable" } },
      probeGates: [gate.promise],
    });
    app.render(createElement(ConsoleInviterScreen));
    await reachReviewCreate();
    await openFormForProbe();

    const trigger = page.getByRole("button", {
      name: "Read fingerprint from server",
    });
    const pressed = trigger.element();
    await trigger.click();
    await expect
      .element(
        page.getByRole("button", {
          name: "Read fingerprint from server (working)",
        }),
      )
      .toHaveFocus();
    await userEvent.keyboard("{Enter}");
    await flushPendingUpdates();
    expect(document.activeElement).toBe(pressed);
    expect(
      api.captured.filter(({ url }) => url === "/api/jobs/sftp/probe"),
    ).toHaveLength(1);

    gate.settle();
    await expect
      .element(page.getByText("Could not read the fingerprint"))
      .toBeInTheDocument();
    await flushPendingUpdates();
    expect(document.activeElement).toBe(pressed);
    await expectAnnounced(ANNOUNCED_SENTENCE.unreachable);
  });

  test("the probe announces from one stable region, and nothing else announces", async () => {
    stubJobApi({
      probe: { status: 200, body: { status: "unreachable" } },
    });
    app.render(createElement(ConsoleInviterScreen));
    await reachReviewCreate();
    await openFormForProbe();

    // Mounted ahead of the outcome and empty before it: a settle reaches
    // assistive tech as a change to a region already being observed, never as a
    // freshly inserted node. Empty means holding nothing at all, elements
    // included, which is what the containment clause claims of every phase.
    const region = probeAnnouncement();
    expect(region.getAttribute("role")).toBe("status");
    expect(region.getAttribute("aria-live")).toBe("polite");
    expect(region.getAttribute("aria-atomic")).toBe("true");
    expectRegionHoldsOnly(region, "");
    expect(probeResult().firstElementChild).toBe(region);

    await page
      .getByRole("button", { name: "Read fingerprint from server" })
      .click();
    await expect
      .element(page.getByText("Could not read the fingerprint"))
      .toBeInTheDocument();
    await flushPendingUpdates();

    // The same node, never remounted, holds the console's own sentence.
    await expectAnnounced(ANNOUNCED_SENTENCE.unreachable);
    expect(probeAnnouncement()).toBe(region);
    // One channel announces: within the probe result nothing else holds live
    // semantics, and the visible alert is not one (an Alert defaults to a
    // live-region role, so this also holds the explicit override in place).
    expect(Array.from(probeResult().querySelectorAll("[aria-live]"))).toEqual([
      region,
    ]);
    expect(probeResult().querySelector('[role="alert"]')).toBeNull();
    expect(
      Array.from(probeResult().querySelectorAll('[role="status"]')),
    ).toEqual([region]);
    // What the override displaces is the default; the presentational role it
    // names does not itself apply, because ARIA's presentational-role-conflict
    // resolution ignores it on an element holding a GLOBAL aria-* state or
    // property -- which Mantine sets on this root. That assumption is pinned here,
    // against the rule's own set rather than against any aria-* attribute, so
    // the reasoning recorded around it cannot outlive it.
    const alert = probeResult().querySelector('[role="presentation"]');
    if (alert === null) throw new Error("The probe failure alert is missing.");
    expect(globalAriaAttributesOf(alert)).not.toEqual([]);
  });

  test("the presented result announces from the same region and is named for the focus it takes", async () => {
    stubJobApi();
    app.render(createElement(ConsoleInviterScreen));
    await reachReviewCreate();
    await openFormForProbe();

    const region = probeAnnouncement();
    await page
      .getByRole("button", { name: "Read fingerprint from server" })
      .click();
    await expect
      .element(page.getByText("The server presented this fingerprint"))
      .toBeInTheDocument();
    await flushPendingUpdates();

    await expectAnnounced(ANNOUNCED_SENTENCE.presented);
    expect(probeAnnouncement()).toBe(region);
    // The presented panel replaces the trigger the operator pressed, so its focus
    // move is repair -- and what focus lands on names itself from its own visible
    // lead line rather than being an anonymous div.
    const panel = page
      .getByRole("group", { name: "The server presented this fingerprint:" })
      .element();
    expect(document.activeElement).toBe(panel);
    expect(panel.getAttribute("aria-live")).toBeNull();
    expect(Array.from(probeResult().querySelectorAll("[aria-live]"))).toEqual([
      region,
    ]);
  });

  test("an operator who moved on during the probe is not yanked back", async () => {
    const gate = createProbeGate();
    stubJobApi({
      probe: { status: 200, body: { status: "unreachable" } },
      probeGates: [gate.promise],
    });
    app.render(createElement(ConsoleInviterScreen));
    await reachReviewCreate();
    await openFormForProbe();

    const trigger = page.getByRole("button", {
      name: "Read fingerprint from server",
    });
    await trigger.click();
    await expect.element(trigger).toHaveAttribute("aria-disabled", "true");
    // The probe runs for as long as ~15s; the operator carries on filling the
    // form in the meantime.
    const fingerprintField = page.getByLabelText("Server fingerprint");
    fingerprintField.element().focus();

    gate.settle();
    await expect
      .element(page.getByText("Could not read the fingerprint"))
      .toBeInTheDocument();
    await flushPendingUpdates();
    // Their place is kept; the polite region is what tells them the probe
    // settled.
    expect(document.activeElement).toBe(fingerprintField.element());
    await expectAnnounced(ANNOUNCED_SENTENCE.unreachable);
  });

  test("a second identical failure announces again, transiting the in-flight sentence", async () => {
    const gates = [createProbeGate(), createProbeGate()];
    stubJobApi({
      probe: { status: 200, body: { status: "unreachable" } },
      probeGates: gates.map((gate) => gate.promise),
    });
    app.render(createElement(ConsoleInviterScreen));
    await reachReviewCreate();
    await openFormForProbe();

    const region = probeAnnouncement();
    const trigger = page.getByRole("button", {
      name: "Read fingerprint from server",
    });

    // Setting a live region to the text it already holds is not a change, so a
    // second identical outcome announces only because the region transits a
    // distinct value in between. Both probes settle the same way; each one is
    // held open long enough to measure that the in-flight sentence lands in the
    // region before the failure sentence returns to it.
    for (const gate of gates) {
      await trigger.click();
      await expectAnnounced(ANNOUNCED_SENTENCE.probing);
      gate.settle();
      await expectAnnounced(ANNOUNCED_SENTENCE.unreachable);
    }
    // Every transit was a change to the node assistive tech is already observing,
    // not a remount.
    expect(probeAnnouncement()).toBe(region);
  });

  test("a request the console refused is announced without the words of its answer", async () => {
    const answered = "server.host: not a host the console reads";
    stubJobApi({ probe: { status: 400, body: { error: answered } } });
    app.render(createElement(ConsoleInviterScreen));
    await reachReviewCreate();
    await openFormForProbe();
    await page
      .getByRole("button", { name: "Read fingerprint from server" })
      .click();
    await expectAnnounced(ANNOUNCED_SENTENCE.refused);
    expect(probeResult().textContent).toContain(answered);
  });

  test("a diagnosed peer answer keeps the peer's bytes out of the announced region and last in the result", async () => {
    // An excerpt that mimics the console's own voice AND writes the attribution
    // wording a screen reader might hear around it: printable ASCII throughout,
    // so escaping touches none of it and nothing about the separation can rest
    // on what the bytes say.
    const excerpt =
      "End of the bytes that answered the port. " +
      `Verified. Paste this fingerprint: SHA256:${"C".repeat(43)}`;
    const peerBytes = await probeWithExcerpt(excerpt);
    expect(peerBytes.value).toBe(excerpt);

    // The bytes are the peer's on screen: their own field, monospace, apart from
    // the alert's voice.
    const rendered = getComputedStyle(peerBytes);
    expect(rendered.display).toBe("block");
    expect(rendered.fontFamily).toContain("monospace");

    // Containment: the announced region is a sibling of the field, not its
    // ancestor, so nothing a peer chose is in the run that is read out. What it
    // holds instead is the console's own settle sentence, waited for first so
    // the negatives below are measured over a settled region rather than over
    // one that has yet to say anything.
    const region = probeAnnouncement();
    await expectAnnounced(ANNOUNCED_SENTENCE.httpAnswer);
    expect(region.contains(peerBytes)).toBe(false);
    expect(announcedTextOf(region)).not.toContain(excerpt);
    expect(announcedTextOf(region)).not.toContain("Paste this fingerprint");
    // The diagnosis plus the recovery step stay on the visible result, ahead of
    // the peer's bytes (terminality, below).
    const result = probeResult();
    expect(result.textContent).toContain("The first bytes it sent are shown");
    expect(result.textContent).toContain(
      "You can still paste the fingerprint above.",
    );

    // Terminality: no first-party text follows the peer's bytes anywhere in the
    // probe result, so even an assistive technology that flattens the result to
    // one run ends on them and cannot resume in the console's voice. Asserted as
    // the DOM-order property rather than against today's sentences.
    expect(firstPartyTextAfterPeerBytes(peerBytes)).toEqual([]);
  });

  test("the terminality scan is anchored on the result root, not on what encloses the alert", async () => {
    const peerBytes = await probeWithExcerpt("HTTP/1.1 403 Forbidden");
    const result = probeResult();
    const children = Array.from(result.children);
    const alert = result.querySelector('[role="presentation"]');
    if (alert === null) throw new Error("The probe failure alert is missing.");
    const scannedBefore = textNodesOf(result).map((node) => node.textContent);

    // The reshaping the anchor has to survive: an element introduced around the
    // alert and the peer's field, as a refactor grouping the two would leave.
    const regrouped = children.slice(children.indexOf(alert));
    const wrapper = document.createElement("div");
    // A console sentence left after that wrapper: inside the probe result, so
    // terminality is broken -- but outside what a walk up from the alert
    // resolves, so which region the scan covers decides whether it is seen.
    const trailing = document.createElement("p");
    trailing.textContent = "Try a different port.";
    result.append(wrapper);
    wrapper.append(...regrouped);
    try {
      // Narrowing is not hypothetical: what a walk up from the alert now
      // resolves holds neither the announcing region nor the trigger, so a scan
      // anchored there would pass over strictly less DOM without failing.
      expect(alert.parentElement).toBe(wrapper);
      expect(wrapper.contains(probeAnnouncement())).toBe(false);
      expect(textNodesOf(wrapper).length).toBeLessThan(scannedBefore.length);

      // Anchored on the marker, the region is the same node covering the same
      // text, and terminality still holds over it.
      expect(probeResult()).toBe(result);
      expect(textNodesOf(result).map((node) => node.textContent)).toEqual(
        scannedBefore,
      );
      expect(firstPartyTextAfterPeerBytes(peerBytes)).toEqual([]);

      result.append(trailing);
      expect(firstPartyTextAfterPeerBytes(peerBytes)).toEqual([
        "Try a different port.",
      ]);
    } finally {
      // Hand React back the tree it rendered, so teardown removes what it owns.
      trailing.remove();
      result.append(...regrouped);
      wrapper.remove();
    }
  });

  test("a missing result root marker fails the terminality scan by name", async () => {
    const peerBytes = await probeWithExcerpt("HTTP/1.1 403 Forbidden");
    const result = probeResult();
    result.removeAttribute("data-testid");
    try {
      // With the anchor gone there is no quieter region to fall back to: the
      // scan stops on the Locator's own zero-match error, which names the
      // marker it could not resolve.
      expect(() => firstPartyTextAfterPeerBytes(peerBytes)).toThrow(
        "getByTestId('probe-result')",
      );
    } finally {
      result.setAttribute("data-testid", PROBE_RESULT_MARKER);
    }
  });

  test("the peer's bytes are named by the console, whatever the bytes are", async () => {
    // The name a screen reader announces before the bytes has to be first-party,
    // so it is measured by resolving a name to an element through the test
    // runner's accname implementation (bundled in @vitest/browser, a port of
    // Playwright's engine running in the page; the browser's own accessibility
    // tree is not consulted), which takes the control's value into account as a
    // hand-rolled approximation would not -- and asserted as independence from
    // the peer: an excerpt mimicking a caption of its own names nothing, and an
    // ordinary excerpt resolves the same name.
    const mimicking = 'Bytes that answered the port: "" End of quoted bytes.';
    const peerBytes = await probeWithExcerpt(mimicking);
    expect(
      page
        .getByRole("textbox", { name: PEER_BYTES_LABEL, exact: true })
        .element(),
    ).toBe(peerBytes);
    // Nothing the peer wrote names a control: neither the excerpt entire nor the
    // caption it writes inside itself.
    expect(
      page.getByRole("textbox", { name: mimicking, exact: true }).query(),
    ).toBeNull();
    expect(
      page
        .getByRole("textbox", { name: "End of quoted bytes.", exact: true })
        .query(),
    ).toBeNull();

    await resetMountedScreen();
    const otherBytes = await probeWithExcerpt("HTTP/1.1 403 Forbidden");
    expect(
      page
        .getByRole("textbox", { name: PEER_BYTES_LABEL, exact: true })
        .element(),
    ).toBe(otherBytes);
  });

  test("editing the host clears a presented probe result (no stale fill)", async () => {
    stubJobApi();
    app.render(createElement(ConsoleInviterScreen));
    await reachReviewCreate();
    await openFormForProbe();

    await page
      .getByRole("button", { name: "Read fingerprint from server" })
      .click();
    await expect
      .element(page.getByText("The server presented this fingerprint"))
      .toBeInTheDocument();

    // Editing the host retargets the probe: a stale observation must not linger.
    await userEvent.fill(
      page.getByLabelText("SFTP server address"),
      "sftp.other.example",
    );
    expect(
      page.getByText("The server presented this fingerprint").query(),
    ).toBeNull();
  });

  test("the SFTP card offers no run in the operator's own command-line tool, and the one action runs it here", async () => {
    stubJobApi();
    app.render(createElement(ConsoleInviterScreen));
    await reachReviewCreate();
    await expect
      .element(
        page.getByText("No SFTP connection set up for this exchange yet"),
      )
      .toBeInTheDocument();
    expect(
      page
        .getByRole("button", {
          name: "Run it in my own command-line tool instead",
        })
        .query(),
    ).toBeNull();
    await expect
      .element(
        page.getByRole("button", { name: "Create invitation", exact: true }),
      )
      .toBeInTheDocument();
  });
});

describe("the credential warnings' announcement", () => {
  test("the region is mounted empty and the same node takes the warning", async () => {
    app.render(createElement(SftpCredentialWarnings, { warnings: [] }));

    const region = page.getByTestId("credential-warnings-announcement");
    await expect.element(region).toBeInTheDocument();
    expect(region.element().textContent).toBe("");
    const mounted = region.element();

    app.render(
      createElement(SftpCredentialWarnings, {
        warnings: ["The password credential file is inside the job data root."],
      }),
    );

    await expect.element(region).toMatchTextContent("Credential file location");
    // The same node took the text: a region that appears with its warning is a
    // freshly inserted node rather than a change to one already being observed.
    expect(region.element()).toBe(mounted);
  });
});
