/// <reference types="@vitest/browser-playwright/context" />

import { afterEach, describe, expect, test, vi } from "vitest";

import { page, userEvent } from "vitest/browser";

import { createElement, useState } from "react";

// Load Mantine's stylesheet so components render with their real geometry.
import "@mantine/core/styles.css";

import {
  IDENTITY_DEFAULT_LOCATION_LABEL,
  IDENTITY_LABEL_REQUIRED_REASON,
  IDENTITY_MISSING_PROBLEM,
  RECEIPTS_DEFAULT,
  RECEIPT_LOCATION_NOTICE,
  RETENTION_NOTE_NOTICE,
  RETENTION_NOTE_PLACEHOLDER,
  SIGNING_IDENTITY_DIVERGENCE_POINTER,
  otherSigningKeyNotice,
  sharedKeyFolderAdvisory,
  signingFolderIdentityAtRestNotice,
} from "@psi/receiptsModel";
import {
  IN_PLACE_IDENTITY_FILE_NOTICE,
  IN_PLACE_IDENTITY_WRITTEN_NOTICE,
} from "@console/mountedConfiguration";
import { ReceiptsCard } from "@console/ReceiptsCard";

import { createAppMount, flushPendingUpdates } from "./renderApp";
import { disclosureToggle, openDisclosure } from "./collapsePanels";
import { expectWorkingFolderCommandPerShell } from "./workingFolderCommandBlocks";

import type {
  JobRendezvousConfig,
  SigningFolderIdentity,
} from "@psi/jobClient/workInputClient";
import type {
  ReceiptsDraft,
  ReceiptsPartnerFingerprint,
} from "@psi/receiptsModel";
import type { InPlaceSigningIdentityShown } from "@console/mountedConfiguration";
import type { ReactElement } from "react";

// The console's receipts card against a stubbed signing endpoint. What
// `receiptsModel` decides is pinned by the unit suite; what this one covers is the
// card's own behaviour around a request that takes real time -- the console
// spawns the CLI's `fingerprint` child -- while the operator keeps editing beside
// it. The draft is REPLACED wholesale by `onChange`, so a resolution that
// committed the draft it was started with would silently undo an edit made while
// it ran, up to and including putting back a mode the operator had left.

/** A canonical 43-character fingerprint: the final character comes from the
 * aligned set core's regex requires. */
const FINGERPRINT = "B".repeat(42) + "A";

/** The one an upgraded key has. */
const UPGRADED = "C".repeat(42) + "A";

const IDENTITY_FILE = ".alcove-signing-identity.json";
const CERTIFICATE_FILE = "alcove-certificate.json";

/** The exchange's `linkage_terms.identity`, the one value the request holds. */
const IDENTITY = "Dana Okafor, Riverside Health";

const NOTE = "Filed in the association database; purged after six years.";

/** The card's copy for a `409`, which is what the stale-failure test looks for. */
const BUSY_FAILURE = "Another fingerprint request is still running.";

/** What the card says when the console made no key because the folder it would
 * be in is shared with the partner. */
const SHARED_FOLDER_FAILURE =
  "The console did not make a signing key: it would be in your working folder, which a shared-folder exchange shares with your partner, who could read it and sign as you.";

const EXCHANGE_SHARES_KEY_FOLDER = sharedKeyFolderAdvisory("exchange", {
  onWindows: false,
});
const OPENED_FILE_SHARES_KEY_FOLDER = sharedKeyFolderAdvisory("opened", {
  onWindows: false,
});
const KEY_FOLDER_UNREAD = sharedKeyFolderAdvisory("unread", {
  onWindows: false,
});

/** The card's copy for the CLI's exit 64 at the console's default location,
 * where the identity is in the mounted working directory and this endpoint
 * creates it there. */
const REFUSED_DEFAULT =
  "Your signing key could not be created or read in your working folder. Check that the folder is writable,";

/** The same refusal where the operator picked a location: the console reads
 * that file and creates nothing at it, apart from a file removed between the
 * check and the read, so the copy names the file rather than the folder's
 * mode -- the folder is the one the deployment guide has them mount
 * read-only. */
const REFUSED_PICKED =
  "Your signing key could not be read from the file you picked. It may be unreadable, or not a signing key file.";

interface StubbedResponse {
  status?: number;
  body?: unknown;
}

interface StubOptions {
  /** The responses the endpoint gives, in request order; the last one repeats. */
  responses?: Array<StubbedResponse>;
  /** The entries the secrets browse answers with, when a test opens the picker
   * to change where the signing identity is kept. */
  secretsEntries?: Array<{ name: string; kind: "dir" | "file" }>;
  /** Whether the console has a secrets mount at all; false answers the browse
   * the way an unset JOB_SECRETS_DIR does. */
  secretsConfigured?: boolean;
  /** Gates the responses wait on, taken in request order: the nth request settles
   * when the nth promise does, so a test can drive the card while a request is
   * still in flight. A request past the end of the list settles at once. */
  gates?: Array<Promise<void>>;
}

/** The server's `200` envelope for an attempt that produced a fingerprint. */
function okBody(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    status: "ok",
    fingerprint: FINGERPRINT,
    created: true,
    identityFileName: IDENTITY_FILE,
    boundIdentity: IDENTITY,
    ...overrides,
  };
}

/** One held-open response, standing in for the seconds the real request spends
 * spawning and waiting on the CLI child. */
function createGate(): { promise: Promise<void>; settle: () => void } {
  let settle = (): void => {};
  const promise = new Promise<void>((resolve) => {
    settle = resolve;
  });
  return { promise, settle };
}

/** The console's signing endpoint, stubbed at the global fetch boundary the card
 * reaches through, recording each request body so a test can assert what crossed. */
function stubSigningApi(options: StubOptions = {}): {
  bodies: Array<string>;
  listings: Array<string>;
} {
  const bodies: Array<string> = [];
  const listings: Array<string> = [];
  const realFetch = window.fetch.bind(window);
  const responses = options.responses ?? [{ body: okBody() }];
  let requests = 0;

  vi.stubGlobal(
    "fetch",
    (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const url = String(input);
      if (url.startsWith("/api/jobs/mounts/secrets/entries")) {
        listings.push(url);
        return Promise.resolve(
          new Response(
            JSON.stringify({
              configured: options.secretsConfigured ?? true,
              readable: true,
              entries: options.secretsEntries ?? [],
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          ),
        );
      }
      if (url !== "/api/jobs/signing/fingerprint")
        return realFetch(input, init);
      const index = requests++;
      bodies.push(typeof init?.body === "string" ? init.body : "");
      const answer = responses[Math.min(index, responses.length - 1)];
      const respond = (): Response =>
        answer.body === undefined
          ? new Response(null, { status: answer.status ?? 200 })
          : new Response(JSON.stringify(answer.body), {
              status: answer.status ?? 200,
              headers: { "Content-Type": "application/json" },
            });
      const gate = options.gates?.[index];
      return gate !== undefined
        ? gate.then(respond)
        : Promise.resolve(respond());
    },
  );

  return { bodies, listings };
}

/** The draft the card last passed the harness, so a test can assert on the
 * value a screen would include in the run intent as well as on what is
 * rendered. */
let latestDraft: ReceiptsDraft = RECEIPTS_DEFAULT;

/** What the card last reported of a key being made. */
let makingKey: boolean | undefined;

/** The recommended console layout: the shared folder has a mount of its own. */
const SEPARATE_MOUNT_RENDEZVOUS: JobRendezvousConfig = {
  configured: true,
  locator: "alcove",
  folderName: "alcove",
  sharesDataRoot: false,
  sharesDataRootUncertain: false,
};

/** One mount, so the rendezvous holds the working directory: the card says that
 * the console makes no key there for a shared-folder exchange, and choosing the
 * signed receipt creates no identity. */
const SINGLE_MOUNT_RENDEZVOUS: JobRendezvousConfig = {
  configured: true,
  locator: "alcove",
  folderName: "alcove",
  sharesDataRoot: true,
  sharesDataRootUncertain: false,
};

/** A console whose two shared folders are set wrongly, which reports nothing
 * about what they hold. */
const PROBLEM_RENDEZVOUS: JobRendezvousConfig = {
  configured: false,
  problem: "The two shared folders are the same folder.",
};

/** The folder a native Windows console keeps its key in, and the file. */
const ACCOUNT_FOLDER = "C:\\Users\\dana\\AppData\\Local\\alcove";
const ACCOUNT_FILE = "alcove-signing-identity.json";
const ACCOUNT_KEY: SigningFolderIdentity = {
  folder: ACCOUNT_FOLDER,
  fileName: ACCOUNT_FILE,
  inSharedFolder: false,
  inSharedFolderUncertain: false,
  alsoInWorkingFolder: false,
};
const ACCOUNT_COMMAND = `alcove signing fingerprint --identity-file "${ACCOUNT_FOLDER}\\${ACCOUNT_FILE}"`;

/** A native Windows console with the key in the account's folder. */
const ACCOUNT_RENDEZVOUS: JobRendezvousConfig = {
  ...SEPARATE_MOUNT_RENDEZVOUS,
  onWindows: true,
  signingFolderIdentity: ACCOUNT_KEY,
};

function recordMakingKey(making: boolean): void {
  makingKey = making;
}

/**
 * The card wired the way both screens wire it -- `AcceptorScreen` directly and
 * `InviterScreen` through `ReviewCreateSection` -- with a `useState` setter as
 * `onChange`. That is the contract the concurrent-edit tests turn on: the setter
 * REPLACES the whole draft, so whatever the card passes is the whole of what
 * survives. The only thing wrapped around it is the record of that draft in
 * {@link latestDraft}, taken where the card passes it: recorded in an effect
 * instead, it lands after the render an assertion on the screen already saw,
 * and a test reading it there would read the draft before last.
 */
function ReceiptsHarness({
  identity,
  inPlaceSigningIdentity,
  initialDraft = RECEIPTS_DEFAULT,
  partnerFingerprint,
  runSyncsSharedFolder = true,
  rendezvous = SEPARATE_MOUNT_RENDEZVOUS,
  openedFolderHoldsKeyFolder,
}: {
  identity: string;
  inPlaceSigningIdentity?: InPlaceSigningIdentityShown;
  initialDraft?: ReceiptsDraft;
  partnerFingerprint?: ReceiptsPartnerFingerprint;
  runSyncsSharedFolder?: boolean;
  /** Null is a console that has not reported yet. */
  rendezvous?: JobRendezvousConfig | null;
  openedFolderHoldsKeyFolder?: boolean;
}): ReactElement {
  const [draft, setDraft] = useState<ReceiptsDraft>(initialDraft);
  return createElement(ReceiptsCard, {
    draft,
    identity,
    runSyncsSharedFolder,
    rendezvous: rendezvous ?? undefined,
    openedFolderHoldsKeyFolder,
    inPlaceSigningIdentity,
    ...(partnerFingerprint !== undefined ? { partnerFingerprint } : {}),
    onMakingKey: recordMakingKey,
    onChange: (next: ReceiptsDraft) => {
      latestDraft = next;
      setDraft(next);
    },
  });
}

const app = createAppMount();

afterEach(async () => {
  await flushPendingUpdates();
  app.unmount();
  latestDraft = RECEIPTS_DEFAULT;
  makingKey = undefined;
  vi.unstubAllGlobals();
});

/** The card's own disclosure, matched on its label: the toggle's accessible name
 * includes the collapsed summary after it, which varies with the draft. */
const RECEIPTS_CARD = /Receipts and record keeping/;

const modeSelect = () => page.getByLabelText("What this exchange produces");

const retentionNote = () =>
  page.getByLabelText("Retention note", { exact: true });

/** A draft that arrives with the signed receipt on, as an opened configuration's
 * does: the card sends nothing until the operator asks. */
const SIGNED_DRAFT: ReceiptsDraft = {
  ...RECEIPTS_DEFAULT,
  mode: "certificate",
};

const createButton = () =>
  page.getByRole("button", { name: "Create or show my fingerprint" });

/** The file the secrets browse offers, and the one a test picks. */
const PICKED_IDENTITY = "alcove-signing-identity.json";

/** A picked file whose name holds a right-to-left override, which the browse
 * admits (it bars control characters and separators, not this) and the console
 * echoes back as the name of the file the identity was read from. */
const REORDERING_IDENTITY = `identity\u202egpj.json`;

/** The same name as the card must show it: every character outside printable
 * ASCII escaped, the form the browse's own listing shows. */
const REORDERING_IDENTITY_SHOWN = "identity\\u202egpj.json";

/** Open the identity-location browse and pick the one file it lists. */
async function pickIdentityLocation(name: string): Promise<void> {
  await page
    .getByRole("button", { name: "Choose a file from the secrets folder" })
    .click();
  await page.getByRole("button", { name: `Use ${name}` }).click();
}

async function renderCard(
  identity: string = IDENTITY,
  inPlaceSigningIdentity?: InPlaceSigningIdentityShown,
  initialDraft?: ReceiptsDraft,
  partnerFingerprint?: ReceiptsPartnerFingerprint,
  rendezvous?: JobRendezvousConfig,
  runSyncsSharedFolder?: boolean,
): Promise<void> {
  app.render(
    createElement(ReceiptsHarness, {
      identity,
      inPlaceSigningIdentity,
      ...(initialDraft !== undefined ? { initialDraft } : {}),
      ...(partnerFingerprint !== undefined ? { partnerFingerprint } : {}),
      ...(rendezvous !== undefined ? { rendezvous } : {}),
      ...(runSyncsSharedFolder !== undefined ? { runSyncsSharedFolder } : {}),
    }),
  );
  // The card starts collapsed on both screens, so the test opens it the way an
  // operator does.
  await openDisclosure(RECEIPTS_CARD);
  await expect.element(modeSelect()).toBeInTheDocument();
}

async function chooseCertificateMode(): Promise<void> {
  await userEvent.selectOptions(modeSelect(), "certificate");
  await expect.element(modeSelect()).toHaveValue("certificate");
}

/** Lets a settled response finish crossing the client -- the fetch, the JSON read,
 * and the render either schedules -- before a test asserts on what did NOT
 * happen. A positive assertion polls and needs none of this. */
async function drainSettledResponse(): Promise<void> {
  await flushPendingUpdates();
  await flushPendingUpdates();
  await flushPendingUpdates();
}

test("says a third party checks a signed receipt with both signing fingerprints", async () => {
  await renderCard();
  expect(app.container.textContent).toContain(
    "With a signed receipt, both parties also sign the same statement of the " +
      "agreed terms, so a third party given both signing fingerprints can " +
      "check later that both agreed to them. Set it up when your partnership " +
      "needs that proof. A signed receipt does not show which records were " +
      "sent, how many, or when.",
  );
});

describe("ReceiptsCard: asking the console for this party's fingerprint", () => {
  test("shows the value to share and names the file it was written to", async () => {
    const stub = stubSigningApi();
    await renderCard();
    await chooseCertificateMode();

    await expect
      .element(page.getByLabelText("Your signing key fingerprint"))
      .toMatchTextContent(FINGERPRINT);
    expect(app.container.textContent).toContain("Your signing key was made");
    expect(app.container.textContent).toContain(
      "Send your partner this fingerprint, so they can check that the key is yours.",
    );
    expect(app.container.textContent).toContain(IDENTITY_FILE);
    expect(latestDraft.ownFingerprint).toBe(FINGERPRINT);
    // The request holds the label and nothing else while the export is off.
    expect(JSON.parse(stub.bodies[0])).toEqual({
      identity: IDENTITY,
      sharedFolders: "console",
    });
    // Create-or-reuse, so the action renames itself once a value is on screen.
    await expect
      .element(page.getByRole("button", { name: "Show it again" }))
      .toBeInTheDocument();
  });

  test("binds the name the terms state, not a copy of its own", async () => {
    // The label is `linkage_terms.identity` as the run will state it, sent
    // verbatim: a trim or a re-normalization here would bind the key to a name
    // those terms do not state, which the run then refuses at identity load.
    const asTheTermsStateIt = `${IDENTITY} `;
    const stub = stubSigningApi();
    await renderCard(asTheTermsStateIt);
    await chooseCertificateMode();

    await expect
      .element(page.getByLabelText("Your signing key fingerprint"))
      .toMatchTextContent(FINGERPRINT);
    expect(JSON.parse(stub.bodies[0])).toEqual({
      identity: asTheTermsStateIt,
      sharedFolders: "console",
    });
  });

  test("distinguishes an identity that was already there", async () => {
    stubSigningApi({ responses: [{ body: okBody({ created: false }) }] });
    await renderCard();
    await chooseCertificateMode();

    await expect
      .element(page.getByLabelText("Your signing key fingerprint"))
      .toMatchTextContent(FINGERPRINT);
    expect(app.container.textContent).toContain(
      "Your signing key was already set up",
    );
  });

  test("points at the refusal when the identity is bound to another name", async () => {
    // The identity holds the name it was bound to when it was created, and showing
    // the fingerprint again does not rebind it, so this exchange's own name can
    // differ -- a run the CLI refuses at identity load. The card holds the pointer;
    // the whole statement is at the control that starts the exchange.
    stubSigningApi({
      responses: [
        { body: okBody({ created: false, boundIdentity: "County Registrar" }) },
      ],
    });
    await renderCard();
    await chooseCertificateMode();

    await expect
      .element(page.getByText(SIGNING_IDENTITY_DIVERGENCE_POINTER))
      .toBeInTheDocument();
    // The bound name reaches the draft, which is what the run control reads.
    expect(latestDraft.boundIdentity).toBe("County Registrar");
  });

  test("says nothing about a bound name that matches this exchange", async () => {
    stubSigningApi({
      responses: [{ body: okBody() }],
    });
    await renderCard();
    await chooseCertificateMode();

    await expect
      .element(page.getByLabelText("Your signing key fingerprint"))
      .toMatchTextContent(FINGERPRINT);
    await drainSettledResponse();
    expect(app.container.textContent).not.toContain(
      SIGNING_IDENTITY_DIVERGENCE_POINTER,
    );
  });

  test("holds the export toggle and names what it wrote", async () => {
    const stub = stubSigningApi({
      responses: [{ body: okBody({ certificateFileName: CERTIFICATE_FILE }) }],
    });
    await renderCard(IDENTITY, undefined, SIGNED_DRAFT);

    await page.getByLabelText("Also write out my public certificate").click();
    await createButton().click();

    await expect
      .element(page.getByLabelText("Your signing key fingerprint"))
      .toMatchTextContent(FINGERPRINT);
    expect(app.container.textContent).toContain(
      `Your public certificate is in ${CERTIFICATE_FILE}.`,
    );
    expect(JSON.parse(stub.bodies[0])).toEqual({
      identity: IDENTITY,
      sharedFolders: "console",
      exportCertificate: true,
    });
  });

  test("a picked location rides the request as a locator, never a path", async () => {
    // The whole point of the browse: the operator names the file by picking it,
    // and what leaves the browser is the mount id and the segments it listed.
    const stub = stubSigningApi({
      secretsEntries: [{ name: PICKED_IDENTITY, kind: "file" }],
      responses: [
        { body: okBody({ created: false, identityFileName: PICKED_IDENTITY }) },
      ],
    });
    await renderCard(IDENTITY, undefined, SIGNED_DRAFT);

    await pickIdentityLocation(PICKED_IDENTITY);
    // Asked as an identity browse, which the listing answers with the
    // console's own names that a credential browse leaves out.
    expect(stub.listings).not.toHaveLength(0);
    for (const listing of stub.listings)
      expect(
        new URL(listing, "http://localhost").searchParams.get("purpose"),
      ).toBe("signing-identity");
    await expect
      .element(page.getByRole("button", { name: "Show my fingerprint" }))
      .toBeInTheDocument();
    await page.getByRole("button", { name: "Show my fingerprint" }).click();

    await expect
      .element(page.getByLabelText("Your signing key fingerprint"))
      .toMatchTextContent(FINGERPRINT);
    expect(JSON.parse(stub.bodies[0])).toEqual({
      identity: IDENTITY,
      sharedFolders: "console",
      identityLocation: { mount: "secrets", subPath: [PICKED_IDENTITY] },
    });
    expect(latestDraft.identityLocation).toEqual({
      mount: "secrets",
      subPath: [PICKED_IDENTITY],
    });
    // What the card shows is the locator's own segments, not the picked file's
    // path in the container, which the console never sent either.
    expect(app.container.textContent).toContain(`secrets / ${PICKED_IDENTITY}`);
    expect(app.container.textContent).not.toContain("/run/secrets");
    expect(app.container.textContent).not.toContain(IDENTITY_FILE);
  });

  test("a picked name that reorders the line is shown escaped", async () => {
    // The name rides the console's answer back and lands in the line that tells
    // the operator which file signed. Rendered raw, the override reorders that
    // line into a different claim about which file was read.
    stubSigningApi({
      secretsEntries: [{ name: REORDERING_IDENTITY, kind: "file" }],
      responses: [
        {
          body: okBody({
            created: false,
            identityFileName: REORDERING_IDENTITY,
          }),
        },
      ],
    });
    await renderCard(IDENTITY, undefined, SIGNED_DRAFT);

    await pickIdentityLocation(REORDERING_IDENTITY_SHOWN);
    await page.getByRole("button", { name: "Show my fingerprint" }).click();

    await expect
      .element(page.getByLabelText("Your signing key fingerprint"))
      .toMatchTextContent(FINGERPRINT);
    expect(app.container.textContent).toContain(
      `(${REORDERING_IDENTITY_SHOWN} in your secrets folder)`,
    );
    expect(app.container.textContent).not.toContain("\u202e");
  });

  test("moving the location drops the fingerprint read at the old one", async () => {
    const stub = stubSigningApi({
      secretsEntries: [{ name: PICKED_IDENTITY, kind: "file" }],
    });
    await renderCard();
    await chooseCertificateMode();
    await expect
      .element(page.getByLabelText("Your signing key fingerprint"))
      .toBeInTheDocument();

    await pickIdentityLocation(PICKED_IDENTITY);

    // The value is gone from the draft and from the screen: it was a fact about
    // the key at the old location, and nothing here says the new one holds it.
    expect(latestDraft.ownFingerprint).toBeUndefined();
    await expect
      .element(page.getByLabelText("Your signing key fingerprint"))
      .not.toBeInTheDocument();
    expect(stub.bodies).toHaveLength(1);
  });

  test("nothing at the picked location is reported, not created", async () => {
    stubSigningApi({
      secretsEntries: [{ name: PICKED_IDENTITY, kind: "file" }],
      responses: [{ body: { status: "absent" } }],
    });
    await renderCard(IDENTITY, undefined, SIGNED_DRAFT);
    await pickIdentityLocation(PICKED_IDENTITY);

    const createArgs =
      "signing fingerprint --identity-file /path/to/your/secrets-folder/FILE " +
      "--identity NAME";
    const createBlocks = () =>
      Array.from(app.container.querySelectorAll("pre")).filter((block) =>
        block.textContent.replaceAll('"', "").endsWith(createArgs),
      );
    const shownBefore = createBlocks().length;

    await page.getByRole("button", { name: "Show my fingerprint" }).click();

    await expect
      .element(page.getByText("There is no signing key at the file"))
      .toBeInTheDocument();
    expect(app.container.textContent).toContain(
      "create the key yourself at the command line with the command " +
        "below for your system",
    );
    expectWorkingFolderCommandPerShell(app.container, createArgs);
    // The failure shows the command for each shell beside the notice's own.
    expect(createBlocks()).toHaveLength(shownBefore + 3);
    expect(latestDraft.ownFingerprint).toBeUndefined();
  });

  test("returning to the default folder sends no locator at all", async () => {
    const stub = stubSigningApi({
      secretsEntries: [{ name: PICKED_IDENTITY, kind: "file" }],
    });
    await renderCard(IDENTITY, undefined, SIGNED_DRAFT);
    await pickIdentityLocation(PICKED_IDENTITY);

    await page.getByRole("button", { name: "Use your folder" }).click();
    await createButton().click();

    await expect
      .element(page.getByLabelText("Your signing key fingerprint"))
      .toBeInTheDocument();
    expect(JSON.parse(stub.bodies[0])).toEqual({
      identity: IDENTITY,
      sharedFolders: "console",
    });
    expect(latestDraft.identityLocation).toBeUndefined();
  });

  test("a console with no secrets mount says so in the identity's own terms", async () => {
    // The picker is shared with the credential field, whose remedy is a typed
    // @-file reference beside it. The identity field has no such field, so the
    // notice must name the remedy that is actually open here.
    stubSigningApi({ secretsConfigured: false });
    await renderCard();
    await chooseCertificateMode();

    await page
      .getByRole("button", { name: "Choose a file from the secrets folder" })
      .click();

    await expect
      .element(page.getByText("your signing key stays in your folder"))
      .toBeInTheDocument();
    expect(app.container.textContent).toContain("No separate secrets folder");
    expect(app.container.textContent).not.toContain("type a file reference");
    expect(app.container.textContent).toContain(
      "create your signing key file there with the command below for your " +
        "system, with NAME your name and FILE the file's name, and start the " +
        "console again.",
    );
    const blocks = expectWorkingFolderCommandPerShell(
      app.container,
      "signing fingerprint --identity-file /path/to/your/secrets-folder/FILE " +
        "--identity NAME",
    );
    expect(blocks.posix).toContain(
      '--mount "type=bind,src=/path/to/your/secrets-folder,' +
        'dst=/path/to/your/secrets-folder" ',
    );
    expect(blocks.windows).toContain(
      '--mount "type=bind,src=C:\\path\\to\\your\\secrets-folder,' +
        'dst=/path/to/your/secrets-folder" ',
    );
    expect(app.container.textContent).not.toContain(" -it ");
  });

  test("names re-keying as a run without a terminal for each shell, at either location", async () => {
    stubSigningApi({
      secretsEntries: [{ name: PICKED_IDENTITY, kind: "file" }],
    });
    await renderCard();
    await chooseCertificateMode();

    await expect
      .element(
        page.getByText("Replacing it is a command-line action", {
          exact: false,
        }),
      )
      .toBeInTheDocument();
    expect(app.container.textContent).toContain(
      "Replacing it is a command-line action, with the command below for " +
        "your system and NAME your name, because",
    );
    expectWorkingFolderCommandPerShell(
      app.container,
      "signing fingerprint --identity-file .alcove-signing-identity.json --force " +
        "--identity NAME",
    );

    await pickIdentityLocation(PICKED_IDENTITY);

    await expect
      .element(
        page.getByText("and FILE the file you picked, because", {
          exact: false,
        }),
      )
      .toBeInTheDocument();
    const picked = expectWorkingFolderCommandPerShell(
      app.container,
      "signing fingerprint --identity-file /path/to/your/secrets-folder/FILE " +
        "--force --identity NAME",
    );
    expect(picked.posix).toContain(
      '--mount "type=bind,src=/path/to/your/secrets-folder,' +
        'dst=/path/to/your/secrets-folder" ',
    );
    // The picked-location notice names the identity's creation for each
    // shell too.
    expectWorkingFolderCommandPerShell(
      app.container,
      "signing fingerprint --identity-file /path/to/your/secrets-folder/FILE " +
        "--identity NAME",
    );
    expect(app.container.textContent).not.toContain(" -it ");
  });

  test("withholds the request while this exchange states no identity", async () => {
    const stub = stubSigningApi();
    await renderCard("");
    await chooseCertificateMode();

    await expect.element(createButton()).toBeDisabled();
    await drainSettledResponse();
    expect(stub.bodies).toEqual([]);
    expect(app.container.textContent).toContain(IDENTITY_LABEL_REQUIRED_REASON);
    // The reason is wired to the control, so an operator who lands on the
    // disabled button hears why rather than finding it inert.
    const describedBy = createButton()
      .element()
      .getAttribute("aria-describedby");
    expect(describedBy).not.toBeNull();
    expect(document.getElementById(describedBy ?? "")?.textContent).toBe(
      IDENTITY_LABEL_REQUIRED_REASON,
    );
  });
});

describe("ReceiptsCard: choosing the signed receipt", () => {
  test("asks for the key once, with no press of the button", async () => {
    const stub = stubSigningApi();
    await renderCard();
    await chooseCertificateMode();

    await expect
      .element(page.getByLabelText("Your signing key fingerprint"))
      .toMatchTextContent(FINGERPRINT);
    await userEvent.fill(retentionNote(), NOTE);
    await drainSettledResponse();
    expect(stub.bodies.map((body) => JSON.parse(body) as unknown)).toEqual([
      { identity: IDENTITY, sharedFolders: "console" },
    ]);
  });

  test("reports no missing key while the one asked for is being made", async () => {
    const gate = createGate();
    stubSigningApi({ gates: [gate.promise] });
    await renderCard();
    await chooseCertificateMode();

    await expect
      .element(createButton())
      .toHaveAttribute("data-loading", "true");
    expect(app.container.textContent).not.toContain(IDENTITY_MISSING_PROBLEM);
    expect(makingKey).toBe(true);
    gate.settle();
    await expect
      .element(page.getByRole("button", { name: "Show it again" }))
      .toBeInTheDocument();
    await vi.waitFor(() => expect(makingKey).toBe(false));
  });

  test("where the shared folder is the working folder, warns and makes nothing until the button is pressed", async () => {
    const stub = stubSigningApi();
    await renderCard(
      IDENTITY,
      undefined,
      undefined,
      undefined,
      SINGLE_MOUNT_RENDEZVOUS,
    );
    await expect
      .element(modeSelect())
      .toHaveAccessibleDescription("Each party signs with a key of its own.");
    await chooseCertificateMode();

    await expect
      .element(page.getByText(EXCHANGE_SHARES_KEY_FOLDER))
      .toBeInTheDocument();
    await drainSettledResponse();
    expect(stub.bodies).toEqual([]);
    expect(app.container.textContent).toContain(IDENTITY_MISSING_PROBLEM);

    await createButton().click();
    await expect
      .element(page.getByLabelText("Your signing key fingerprint"))
      .toMatchTextContent(FINGERPRINT);
    expect(stub.bodies).toHaveLength(1);
  });

  test.each([
    ["a shared-folder run", true],
    ["a run over another channel", false],
  ])(
    "while the two shared folders are set wrongly, %s warns and makes nothing until the button is pressed",
    async (_run, runSyncsSharedFolder) => {
      const stub = stubSigningApi();
      await renderCard(
        IDENTITY,
        undefined,
        undefined,
        undefined,
        PROBLEM_RENDEZVOUS,
        runSyncsSharedFolder,
      );
      await expect
        .element(modeSelect())
        .toHaveAccessibleDescription("Each party signs with a key of its own.");
      await chooseCertificateMode();

      await expect
        .element(page.getByText(KEY_FOLDER_UNREAD))
        .toBeInTheDocument();
      await drainSettledResponse();
      expect(stub.bodies).toEqual([]);

      await createButton().click();
      await expect
        .element(page.getByLabelText("Your signing key fingerprint"))
        .toMatchTextContent(FINGERPRINT);
      expect(stub.bodies).toHaveLength(1);
    },
  );

  test("while the two shared folders are set wrongly, still makes a key the console places outside them", async () => {
    const stub = stubSigningApi();
    await renderCard(IDENTITY, undefined, undefined, undefined, {
      ...PROBLEM_RENDEZVOUS,
      onWindows: true,
      signingFolderIdentity: ACCOUNT_KEY,
    });
    await chooseCertificateMode();

    await expect
      .element(page.getByLabelText("Your signing key fingerprint"))
      .toMatchTextContent(FINGERPRINT);
    expect(stub.bodies).toHaveLength(1);
  });

  test("where the shared folder is the working folder, still reads a key file picked elsewhere", async () => {
    const stub = stubSigningApi();
    const identityLocation = {
      mount: "secrets" as const,
      subPath: [PICKED_IDENTITY],
    };
    await renderCard(
      IDENTITY,
      undefined,
      { ...RECEIPTS_DEFAULT, identityLocation },
      undefined,
      SINGLE_MOUNT_RENDEZVOUS,
    );
    await chooseCertificateMode();

    await expect
      .element(page.getByLabelText("Your signing key fingerprint"))
      .toMatchTextContent(FINGERPRINT);
    expect(stub.bodies.map((body) => JSON.parse(body) as unknown)).toEqual([
      { identity: IDENTITY, identityLocation, sharedFolders: "console" },
    ]);
  });

  test("chosen again while the first request runs, waits for its answer and sends no second", async () => {
    const gate = createGate();
    const stub = stubSigningApi({ gates: [gate.promise] });
    await renderCard();
    await chooseCertificateMode();
    await vi.waitFor(() => expect(stub.bodies).toHaveLength(1));
    await userEvent.selectOptions(modeSelect(), "none");
    await chooseCertificateMode();
    await drainSettledResponse();
    await expect
      .element(createButton())
      .toHaveAttribute("data-loading", "true");
    expect(stub.bodies).toHaveLength(1);
    gate.settle();

    await expect
      .element(page.getByLabelText("Your signing key fingerprint"))
      .toMatchTextContent(FINGERPRINT);
    expect(stub.bodies).toHaveLength(1);
    expect(latestDraft.ownFingerprint).toBe(FINGERPRINT);
  });

  test("asked at another location while the first request runs, asks once that one is answered", async () => {
    const gate = createGate();
    const stub = stubSigningApi({
      gates: [gate.promise],
      responses: [
        { body: okBody({ fingerprint: "C".repeat(42) + "A" }) },
        { body: okBody() },
      ],
      secretsEntries: [{ name: PICKED_IDENTITY, kind: "file" }],
    });
    await renderCard();
    await chooseCertificateMode();
    await vi.waitFor(() => expect(stub.bodies).toHaveLength(1));
    await pickIdentityLocation(PICKED_IDENTITY);
    await page.getByRole("button", { name: "Show my fingerprint" }).click();
    await drainSettledResponse();
    expect(stub.bodies).toHaveLength(1);
    gate.settle();

    await expect
      .element(page.getByLabelText("Your signing key fingerprint"))
      .toMatchTextContent(FINGERPRINT);
    expect(stub.bodies).toHaveLength(2);
    expect(JSON.parse(stub.bodies[1])).toEqual({
      identity: IDENTITY,
      sharedFolders: "console",
      identityLocation: { mount: "secrets", subPath: [PICKED_IDENTITY] },
    });
  });

  test("with the fingerprint shown, ticking the export names the button for it", async () => {
    const stub = stubSigningApi({
      responses: [
        { body: okBody() },
        {
          body: okBody({
            created: false,
            certificateFileName: CERTIFICATE_FILE,
          }),
        },
      ],
    });
    await renderCard();
    await chooseCertificateMode();
    await expect
      .element(page.getByRole("button", { name: "Show it again" }))
      .toBeInTheDocument();
    await page.getByLabelText("Also write out my public certificate").click();
    await page
      .getByRole("button", { name: "Write out my certificate" })
      .click();

    await expect
      .element(
        page.getByText(`Your public certificate is in ${CERTIFICATE_FILE}.`),
      )
      .toBeInTheDocument();
    expect(JSON.parse(stub.bodies[1])).toEqual({
      identity: IDENTITY,
      sharedFolders: "console",
      exportCertificate: true,
    });
  });

  test("a draft that arrives with it on asks nothing until the button is pressed", async () => {
    const stub = stubSigningApi();
    await renderCard(IDENTITY, undefined, SIGNED_DRAFT);
    await userEvent.fill(retentionNote(), NOTE);
    await drainSettledResponse();
    expect(stub.bodies).toEqual([]);

    await createButton().click();
    await expect
      .element(page.getByLabelText("Your signing key fingerprint"))
      .toMatchTextContent(FINGERPRINT);
    expect(stub.bodies).toHaveLength(1);
  });

  test("at a location picked earlier reads that file, and never the default folder", async () => {
    const stub = stubSigningApi({
      responses: [{ body: { status: "absent" } }],
    });
    const identityLocation = {
      mount: "secrets" as const,
      subPath: [PICKED_IDENTITY],
    };
    await renderCard(IDENTITY, undefined, {
      ...RECEIPTS_DEFAULT,
      identityLocation,
    });
    await chooseCertificateMode();

    await expect
      .element(page.getByRole("alert").getByText("at the file you picked"))
      .toBeInTheDocument();
    expect(stub.bodies.map((body) => JSON.parse(body) as unknown)).toEqual([
      { identity: IDENTITY, identityLocation, sharedFolders: "console" },
    ]);
    expect(latestDraft.ownFingerprint).toBeUndefined();
  });

  test("a failed request leaves the choice on and the button there to try again", async () => {
    const stub = stubSigningApi({
      responses: [{ status: 500 }, { body: okBody() }],
    });
    await renderCard();
    await chooseCertificateMode();

    await expect
      .element(page.getByText("could not be created or read. Try again."))
      .toBeInTheDocument();
    await expect.element(modeSelect()).toHaveValue("certificate");
    expect(latestDraft.mode).toBe("certificate");

    await createButton().click();
    await expect
      .element(page.getByLabelText("Your signing key fingerprint"))
      .toMatchTextContent(FINGERPRINT);
    expect(stub.bodies).toHaveLength(2);
  });
});

describe("ReceiptsCard: choosing the signed receipt before the console's report", () => {
  const PICKED_LOCATION = {
    mount: "secrets" as const,
    subPath: [PICKED_IDENTITY],
  };

  type Props = Omit<Parameters<typeof ReceiptsHarness>[0], "identity">;

  /** A later call hands the same card new values, as the screen does. */
  function renderHarness(props: Props): void {
    app.render(
      createElement(ReceiptsHarness, { identity: IDENTITY, ...props }),
    );
  }

  async function openCard(props: Props): Promise<void> {
    renderHarness(props);
    await openDisclosure(RECEIPTS_CARD);
    await expect.element(modeSelect()).toBeInTheDocument();
  }

  test("sends nothing, promises no key, and a report with a problem leaves the button to make it", async () => {
    const stub = stubSigningApi();
    await openCard({ rendezvous: null });
    await expect
      .element(modeSelect())
      .toHaveAccessibleDescription("Each party signs with a key of its own.");
    await chooseCertificateMode();
    await drainSettledResponse();
    expect(stub.bodies).toEqual([]);

    renderHarness({ rendezvous: PROBLEM_RENDEZVOUS });
    await expect.element(page.getByText(KEY_FOLDER_UNREAD)).toBeInTheDocument();
    await drainSettledResponse();
    expect(stub.bodies).toEqual([]);

    await createButton().click();
    await expect
      .element(page.getByLabelText("Your signing key fingerprint"))
      .toMatchTextContent(FINGERPRINT);
    expect(stub.bodies).toHaveLength(1);
  });

  test("sends one request once an ordinary report arrives", async () => {
    const stub = stubSigningApi();
    await openCard({ rendezvous: null });
    await chooseCertificateMode();
    await drainSettledResponse();
    expect(stub.bodies).toEqual([]);

    renderHarness({ rendezvous: SEPARATE_MOUNT_RENDEZVOUS });
    await expect
      .element(page.getByLabelText("Your signing key fingerprint"))
      .toMatchTextContent(FINGERPRINT);
    await userEvent.fill(retentionNote(), NOTE);
    await drainSettledResponse();
    expect(stub.bodies).toHaveLength(1);
  });

  test("where the console gave no answer, sends nothing until the button is pressed", async () => {
    const stub = stubSigningApi();
    await openCard({ rendezvous: { configured: false, noAnswer: true } });
    await expect
      .element(modeSelect())
      .toHaveAccessibleDescription("Each party signs with a key of its own.");
    await chooseCertificateMode();
    await drainSettledResponse();
    expect(stub.bodies).toEqual([]);

    await createButton().click();
    await expect
      .element(page.getByLabelText("Your signing key fingerprint"))
      .toMatchTextContent(FINGERPRINT);
    expect(stub.bodies).toHaveLength(1);
  });

  test("sends no second request where the button was pressed before the report arrived", async () => {
    const stub = stubSigningApi();
    await openCard({ rendezvous: null });
    await chooseCertificateMode();
    await createButton().click();
    await expect
      .element(page.getByLabelText("Your signing key fingerprint"))
      .toMatchTextContent(FINGERPRINT);

    renderHarness({ rendezvous: SEPARATE_MOUNT_RENDEZVOUS });
    await drainSettledResponse();
    expect(stub.bodies).toHaveLength(1);
  });

  test("sends nothing where the signed receipt was left before the report arrived", async () => {
    const stub = stubSigningApi();
    await openCard({ rendezvous: null });
    await chooseCertificateMode();
    await userEvent.selectOptions(modeSelect(), "none");

    renderHarness({ rendezvous: SEPARATE_MOUNT_RENDEZVOUS });
    await drainSettledResponse();
    expect(stub.bodies).toEqual([]);
  });

  test("reads a key file picked while the choice is held, and only once", async () => {
    const stub = stubSigningApi({
      secretsEntries: [{ name: PICKED_IDENTITY, kind: "file" }],
    });
    await openCard({ rendezvous: null });
    await chooseCertificateMode();
    await pickIdentityLocation(PICKED_IDENTITY);
    await expect
      .element(page.getByLabelText("Your signing key fingerprint"))
      .toMatchTextContent(FINGERPRINT);

    renderHarness({ rendezvous: SEPARATE_MOUNT_RENDEZVOUS });
    await drainSettledResponse();
    expect(stub.bodies.map((body) => JSON.parse(body) as unknown)).toEqual([
      {
        identity: IDENTITY,
        identityLocation: PICKED_LOCATION,
        sharedFolders: "console",
      },
    ]);
  });

  test("at a location picked earlier needs no report", async () => {
    const stub = stubSigningApi();
    await openCard({
      rendezvous: null,
      initialDraft: {
        ...RECEIPTS_DEFAULT,
        identityLocation: PICKED_LOCATION,
      },
    });
    await chooseCertificateMode();

    await expect
      .element(page.getByLabelText("Your signing key fingerprint"))
      .toMatchTextContent(FINGERPRINT);
    expect(stub.bodies).toHaveLength(1);
  });

  /** Ask for a key at a picked location, hold that request, then go back to
   * the default location. */
  async function holdRequestAtPickedLocation(first: Props): Promise<{
    bodies: Array<string>;
    answer: () => void;
  }> {
    const gate = createGate();
    const stub = stubSigningApi({ gates: [gate.promise] });
    await openCard({
      ...first,
      initialDraft: {
        ...RECEIPTS_DEFAULT,
        identityLocation: PICKED_LOCATION,
      },
    });
    await chooseCertificateMode();
    await vi.waitFor(() => expect(stub.bodies).toHaveLength(1));
    await page.getByRole("button", { name: "Use your folder" }).click();
    return { bodies: stub.bodies, answer: gate.settle };
  }

  test.each<[string, Props, Props]>([
    [
      "a first report with a problem",
      { rendezvous: null },
      { rendezvous: PROBLEM_RENDEZVOUS },
    ],
    [
      "a first report of a shared folder",
      { rendezvous: null },
      { rendezvous: SINGLE_MOUNT_RENDEZVOUS },
    ],
    [
      "a report that now has a problem",
      { rendezvous: SEPARATE_MOUNT_RENDEZVOUS },
      { rendezvous: PROBLEM_RENDEZVOUS },
    ],
    [
      "a report that now says the folder is shared",
      { rendezvous: SEPARATE_MOUNT_RENDEZVOUS },
      { rendezvous: SINGLE_MOUNT_RENDEZVOUS },
    ],
    [
      "a change to a run that syncs the shared folder",
      { rendezvous: SINGLE_MOUNT_RENDEZVOUS, runSyncsSharedFolder: false },
      { rendezvous: SINGLE_MOUNT_RENDEZVOUS, runSyncsSharedFolder: true },
    ],
  ])(
    "a choice behind an earlier request sends nothing after %s",
    async (_name, first, later) => {
      const request = await holdRequestAtPickedLocation(first);
      await userEvent.selectOptions(modeSelect(), "none");
      await chooseCertificateMode();
      await drainSettledResponse();
      renderHarness(later);
      await drainSettledResponse();
      request.answer();
      await drainSettledResponse();

      await expect.element(createButton()).toBeEnabled();
      await expect
        .element(createButton())
        .not.toHaveAttribute("data-loading", "true");
      expect(request.bodies).toHaveLength(1);
      // The missing key is the one alert: no failure is shown.
      expect(page.getByRole("alert").elements()).toHaveLength(1);
      expect(app.container.textContent).toContain(IDENTITY_MISSING_PROBLEM);
      expect(makingKey).toBe(false);
    },
  );

  test("a press behind an earlier request is sent though the folder is shared", async () => {
    const request = await holdRequestAtPickedLocation({
      rendezvous: SINGLE_MOUNT_RENDEZVOUS,
    });
    await createButton().click();
    await drainSettledResponse();
    expect(request.bodies).toHaveLength(1);
    request.answer();

    await expect
      .element(page.getByLabelText("Your signing key fingerprint"))
      .toMatchTextContent(FINGERPRINT);
    expect(request.bodies).toHaveLength(2);
    expect(JSON.parse(request.bodies[1])).toEqual({
      identity: IDENTITY,
      sharedFolders: "console",
    });
  });
});

describe("ReceiptsCard: your partner's fingerprint", () => {
  const PARTNER_FINGERPRINT = "I".repeat(42) + "A";
  const ACCEPTS_ONLY =
    "The exchange accepts only this signing key from your partner.";

  /** Close the card and wait for its closed summary to read `summary`. */
  async function closedSummary(summary: string): Promise<void> {
    await userEvent.click(disclosureToggle(RECEIPTS_CARD));
    await expect
      .element(page.getByText(summary, { exact: true }))
      .toBeInTheDocument();
  }

  test("an opened alcove.yaml stating one shows it and where it comes from", async () => {
    stubSigningApi();
    await renderCard(
      IDENTITY,
      undefined,
      { ...RECEIPTS_DEFAULT, mode: "certificate" },
      { fingerprint: PARTNER_FINGERPRINT, source: "configuration" },
    );

    await expect
      .element(
        page.getByText(
          `From alcove.yaml (signing.partner_fingerprint): ${PARTNER_FINGERPRINT}. ${ACCEPTS_ONLY}`,
        ),
      )
      .toBeInTheDocument();
    await closedSummary("Signed receipt");
  });

  test("an accepted invitation stating one shows it, with no field to enter one", async () => {
    stubSigningApi();
    await renderCard(
      IDENTITY,
      undefined,
      { ...RECEIPTS_DEFAULT, mode: "certificate" },
      { fingerprint: PARTNER_FINGERPRINT, source: "invitation" },
    );

    await expect
      .element(
        page.getByText(
          `From the invitation: ${PARTNER_FINGERPRINT}. ${ACCEPTS_ONLY}`,
        ),
      )
      .toBeInTheDocument();
    expect(
      page.getByRole("textbox", { name: /partner's fingerprint/i }).query(),
    ).toBeNull();
    expect(
      app.container.querySelector("input[placeholder='43 characters']"),
    ).toBeNull();
  });

  test("with none, says the first exchange accepts the certificate presented", async () => {
    stubSigningApi();
    await renderCard();
    await chooseCertificateMode();

    await expect
      .element(
        page.getByText(
          "None yet. The first exchange accepts the signing key your partner signs with and shows you its fingerprint.",
        ),
      )
      .toBeInTheDocument();
    await closedSummary(
      "Signed receipt, partner fingerprint set at first exchange",
    );
  });

  test("with signing off, shows no partner line, even for a fingerprint the file keeps", async () => {
    stubSigningApi();
    await renderCard(IDENTITY, undefined, RECEIPTS_DEFAULT, {
      fingerprint: PARTNER_FINGERPRINT,
      source: "configuration",
    });

    await expect
      .element(modeSelect())
      .toHaveAccessibleDescription(
        "Each party signs with a key of its own. Choosing the signed receipt " +
          "makes yours in your working folder if there is none there.",
      );
    expect(app.container.textContent).not.toContain(PARTNER_FINGERPRINT);
    expect(app.container.textContent).not.toContain("None yet.");
    await closedSummary("Unsigned record only");
  });
});

describe("ReceiptsCard: the retention note", () => {
  test("says where the console saves it, with an example", async () => {
    stubSigningApi();
    await renderCard();

    await expect
      .element(retentionNote())
      .toHaveAccessibleDescription(RETENTION_NOTE_NOTICE);
    await expect
      .element(retentionNote())
      .toHaveAttribute("placeholder", RETENTION_NOTE_PLACEHOLDER);
  });
});

describe("ReceiptsCard: the notices on where files are kept", () => {
  test("are titled by what they say", async () => {
    stubSigningApi();
    await renderCard();
    await chooseCertificateMode();

    await expect
      .element(page.getByText("Where your signing key and receipt are kept"))
      .toBeInTheDocument();
    await expect
      .element(page.getByText(RECEIPT_LOCATION_NOTICE))
      .toBeInTheDocument();
  });
});

describe("ReceiptsCard: the shared-mount warning", () => {
  test("is raised for a run over the console's own shared folder", async () => {
    stubSigningApi();
    await renderCard(
      IDENTITY,
      undefined,
      undefined,
      undefined,
      SINGLE_MOUNT_RENDEZVOUS,
    );
    await chooseCertificateMode();

    await expect
      .element(page.getByText(EXCHANGE_SHARES_KEY_FOLDER))
      .toBeInTheDocument();
  });

  test("where an opened file's shared folder holds the working folder, warns and makes nothing until the button is pressed", async () => {
    const stub = stubSigningApi();
    app.render(
      createElement(ReceiptsHarness, {
        identity: IDENTITY,
        inPlaceSigningIdentity: { kind: "written" },
        rendezvous: SEPARATE_MOUNT_RENDEZVOUS,
        openedFolderHoldsKeyFolder: true,
      }),
    );
    await openDisclosure(RECEIPTS_CARD);
    await expect
      .element(modeSelect())
      .toHaveAccessibleDescription("Each party signs with a key of its own.");
    await chooseCertificateMode();

    await expect
      .element(page.getByText(OPENED_FILE_SHARES_KEY_FOLDER))
      .toBeInTheDocument();
    await drainSettledResponse();
    expect(stub.bodies).toEqual([]);

    await createButton().click();
    await expect
      .element(page.getByLabelText("Your signing key fingerprint"))
      .toMatchTextContent(FINGERPRINT);
    expect(stub.bodies).toHaveLength(1);
  });

  test("where an opened file's shared folder is apart from the working folder, is withheld and the choice makes the key", async () => {
    const stub = stubSigningApi();
    app.render(
      createElement(ReceiptsHarness, {
        identity: IDENTITY,
        inPlaceSigningIdentity: { kind: "written" },
        rendezvous: SINGLE_MOUNT_RENDEZVOUS,
        openedFolderHoldsKeyFolder: false,
      }),
    );
    await openDisclosure(RECEIPTS_CARD);
    await chooseCertificateMode();

    await expect
      .element(page.getByLabelText("Your signing key fingerprint"))
      .toMatchTextContent(FINGERPRINT);
    expect(stub.bodies).toHaveLength(1);
    for (const warning of [])
      expect(page.getByText(warning).query()).toBeNull();
  });
});

describe("ReceiptsCard: where the default key is kept", () => {
  const shown = () => app.container.textContent;
  /** The commands shown, in page order. */
  const commands = () =>
    [...app.container.querySelectorAll("pre")].map((pre) => pre.textContent);

  test("names the working folder where the console reports no other place", async () => {
    stubSigningApi();
    await renderCard();
    await expect
      .element(modeSelect())
      .toHaveAccessibleDescription(
        "Each party signs with a key of its own. Choosing the signed receipt makes yours in your working folder if there is none there.",
      );
    await chooseCertificateMode();
    await expect
      .element(page.getByLabelText("Your signing key fingerprint"))
      .toMatchTextContent(FINGERPRINT);

    for (const sentence of [
      "By default the console creates it in your working folder, or in the folder mounted at /run/signing where there is one. You can also pick a file in your secrets folder. Either way the configuration you take to the command line names the same file.",
      "In use:Your working folder (default)",
      "Your signing key was made (.alcove-signing-identity.json in your working folder).",
      "Your signing key is written into your working folder, beside this exchange's other files, because it has to outlive the run and be a file you still have afterwards. Treat that folder like the results themselves: keep it readable only by you, and do not put it on shared storage. To keep the key apart from them, mount a folder of its own at /run/signing and start the console again.",
    ])
      expect(shown()).toContain(sentence);
  });

  test("names the account's folder and file, and asks for the key though the working folder is shared", async () => {
    const stub = stubSigningApi({
      responses: [
        {
          body: okBody({
            identityFileName: ACCOUNT_FILE,
            identityFolder: ACCOUNT_FOLDER,
          }),
        },
      ],
    });
    await renderCard(IDENTITY, undefined, undefined, undefined, {
      ...SINGLE_MOUNT_RENDEZVOUS,
      signingFolderIdentity: ACCOUNT_KEY,
    });
    await expect
      .element(modeSelect())
      .toHaveAccessibleDescription(
        `Each party signs with a key of its own. Choosing the signed receipt makes yours in ${ACCOUNT_FOLDER} if there is none there.`,
      );
    await chooseCertificateMode();

    await expect
      .element(page.getByLabelText("Your signing key fingerprint"))
      .toMatchTextContent(FINGERPRINT);
    expect(stub.bodies).toHaveLength(1);
    for (const sentence of [
      `By default the console keeps it as ${ACCOUNT_FILE} in ${ACCOUNT_FOLDER}. To keep it somewhere else, pick a file in your secrets folder. Either way`,
      `In use:${ACCOUNT_FILE} in ${ACCOUNT_FOLDER} (default)`,
      `Your signing key was made (${ACCOUNT_FILE} in ${ACCOUNT_FOLDER}).`,
      signingFolderIdentityAtRestNotice(ACCOUNT_KEY),
    ])
      expect(shown()).toContain(sentence);
    expect(shown()).not.toContain("Before you start this run");
  });

  function renderOpenedAccountKeyCard(holdsKeyFolder: boolean) {
    app.render(
      createElement(ReceiptsHarness, {
        identity: IDENTITY,
        inPlaceSigningIdentity: { kind: "written" },
        rendezvous: {
          ...SEPARATE_MOUNT_RENDEZVOUS,
          signingFolderIdentity: ACCOUNT_KEY,
        },
        openedFolderHoldsKeyFolder: holdsKeyFolder,
      }),
    );
    return openDisclosure(RECEIPTS_CARD);
  }

  test("asks for a key in the account's folder where no folder an opened file shares holds it", async () => {
    const stub = stubSigningApi();
    await renderOpenedAccountKeyCard(false);
    await chooseCertificateMode();

    await expect
      .element(page.getByLabelText("Your signing key fingerprint"))
      .toMatchTextContent(FINGERPRINT);
    expect(stub.bodies).toHaveLength(1);
    expect(shown()).not.toContain("Before you start this run");
  });

  test("where a folder an opened file shares holds the account's folder, warns and makes nothing until the button is pressed", async () => {
    const stub = stubSigningApi();
    await renderOpenedAccountKeyCard(true);
    await chooseCertificateMode();

    await expect
      .element(
        page.getByText(
          sharedKeyFolderAdvisory("opened", {
            account: ACCOUNT_KEY,
            onWindows: false,
          }),
        ),
      )
      .toBeInTheDocument();
    await drainSettledResponse();
    expect(stub.bodies).toEqual([]);

    await createButton().click();
    await expect
      .element(page.getByLabelText("Your signing key fingerprint"))
      .toMatchTextContent(FINGERPRINT);
    expect(stub.bodies).toHaveLength(1);
  });

  test("where the account's folder is shared, warns and makes nothing until the button is pressed", async () => {
    const stub = stubSigningApi();
    const key = { ...ACCOUNT_KEY, inSharedFolder: true };
    await renderCard(IDENTITY, undefined, undefined, undefined, {
      ...SEPARATE_MOUNT_RENDEZVOUS,
      signingFolderIdentity: key,
    });
    await expect
      .element(modeSelect())
      .toHaveAccessibleDescription("Each party signs with a key of its own.");
    await chooseCertificateMode();

    await expect
      .element(
        page.getByText(
          sharedKeyFolderAdvisory("exchange", {
            account: key,
            onWindows: false,
          }),
        ),
      )
      .toBeInTheDocument();
    await drainSettledResponse();
    expect(stub.bodies).toEqual([]);

    await createButton().click();
    await expect
      .element(page.getByLabelText("Your signing key fingerprint"))
      .toMatchTextContent(FINGERPRINT);
    expect(stub.bodies).toHaveLength(1);
  });

  test("names the folder of a key left in the working folder, as the console answers it", async () => {
    const folder = "C:\\Users\\dana\\exchange";
    stubSigningApi({
      responses: [{ body: okBody({ created: false, identityFolder: folder }) }],
    });
    await renderCard();
    await chooseCertificateMode();
    await expect
      .element(page.getByText("Your signing key was"))
      .toMatchTextContent(
        `Your signing key was already set up (${IDENTITY_FILE} in ${folder}).`,
      );
  });

  test("a failed request names the account's folder", async () => {
    stubSigningApi({
      responses: [
        { body: { status: "refused" } },
        { body: { status: "sharedFolder" } },
      ],
    });
    await renderCard(
      IDENTITY,
      undefined,
      undefined,
      undefined,
      ACCOUNT_RENDEZVOUS,
    );
    await chooseCertificateMode();
    await expect
      .element(
        page.getByText(
          `Your signing key could not be created or read in ${ACCOUNT_FOLDER}. Check that the folder is writable, that any signing key already in it is intact, and that any alcove.yaml in your working folder is valid YAML. If your working folder is also the one your partner syncs into,`,
        ),
      )
      .toBeInTheDocument();
    expect(shown()).toContain(
      "Fix what you find and try again. The command below prints the reason.",
    );
    expect(commands()).toEqual([
      ACCOUNT_COMMAND,
      `${ACCOUNT_COMMAND} --force --identity "NAME"`,
    ]);

    await createButton().click();
    await expect
      .element(
        page.getByText(
          `it would be in ${ACCOUNT_FOLDER}, which a shared-folder exchange shares with your partner, who could read it and sign as you. Start the console again with ALCOVE_SIGNING_DIR set to a folder of its own that your partner does not sync, then create the key.`,
        ),
      )
      .toBeInTheDocument();
  });

  test("a refused upgrade names the command on the account's file", async () => {
    stubSigningApi({
      responses: [
        { body: okBody({ created: false, upgradable: true }) },
        { body: { status: "refused" } },
        { body: { status: "timeout" } },
      ],
    });
    await renderCard(
      IDENTITY,
      undefined,
      undefined,
      undefined,
      ACCOUNT_RENDEZVOUS,
    );
    await chooseCertificateMode();
    for (const sentence of [
      "The command below upgrades it, or prints the reason it cannot",
      "Run the command below: it upgrades",
    ]) {
      await page
        .getByRole("button", { name: "Upgrade my signing key" })
        .click();
      await expect.element(page.getByText(sentence)).toBeInTheDocument();
      expect(commands()[0]).toBe(`${ACCOUNT_COMMAND} --upgrade`);
    }
    expect(shown()).not.toContain("docker");
  });

  test("an upgrade that failed its export names the export of the account's key", async () => {
    stubSigningApi({
      responses: [
        { body: okBody({ created: false, upgradable: true }) },
        {
          body: okBody({
            created: false,
            fingerprint: UPGRADED,
            replacedFingerprint: FINGERPRINT,
            certificateExportFailed: true,
          }),
        },
      ],
    });
    await renderCard(
      IDENTITY,
      undefined,
      SIGNED_DRAFT,
      undefined,
      ACCOUNT_RENDEZVOUS,
    );
    await page.getByLabelText("Also write out my public certificate").click();
    await createButton().click();
    await page.getByRole("button", { name: "Upgrade my signing key" }).click();
    await expect
      .element(
        page.getByText(
          "Your public certificate was not exported. Export it with the command below.",
        ),
      )
      .toBeInTheDocument();
    expect(commands()[0]).toBe(
      `${ACCOUNT_COMMAND} --export-certificate ${CERTIFICATE_FILE}`,
    );
  });

  test("states a second key in the working folder, and still asks for the key", async () => {
    const stub = stubSigningApi();
    const key = { ...ACCOUNT_KEY, alsoInWorkingFolder: true };
    await renderCard(IDENTITY, undefined, undefined, undefined, {
      ...ACCOUNT_RENDEZVOUS,
      signingFolderIdentity: key,
    });
    await chooseCertificateMode();
    await expect
      .element(page.getByText(otherSigningKeyNotice({ account: key })!))
      .toBeInTheDocument();
    await expect
      .element(page.getByLabelText("Your signing key fingerprint"))
      .toMatchTextContent(FINGERPRINT);
    expect(stub.bodies).toHaveLength(1);
    expect(shown()).not.toContain("Before you start this run");
  });

  test("with the key left in the working folder of a Windows console, names settings and no mount", async () => {
    stubSigningApi({
      responses: [{ body: { status: "sharedFolder" } }],
      secretsConfigured: false,
    });
    await renderCard(IDENTITY, undefined, SIGNED_DRAFT, undefined, {
      ...SINGLE_MOUNT_RENDEZVOUS,
      onWindows: true,
    });
    await expect
      .element(
        page.getByText(
          sharedKeyFolderAdvisory("exchange", { onWindows: true }),
        ),
      )
      .toBeInTheDocument();
    await createButton().click();
    await expect
      .element(
        page.getByText(
          `${SHARED_FOLDER_FAILURE} Start the console again with ALCOVE_SIGNING_DIR set to a folder of its own that your partner does not sync, then create the key.`,
        ),
      )
      .toBeInTheDocument();
    await page
      .getByRole("button", { name: "Choose a file from the secrets folder" })
      .click();
    await expect
      .element(
        page.getByText(
          "so your signing key stays in your folder. To keep it somewhere else, make a separate folder, create your signing key file there with the command below for your system, with NAME your name and FILE the file's name, and start the console again with JOB_SECRETS_DIR set to that folder.",
        ),
      )
      .toBeInTheDocument();
  });

  test("elsewhere the secrets folder is mounted", async () => {
    stubSigningApi({ secretsConfigured: false });
    await renderCard(IDENTITY, undefined, SIGNED_DRAFT);
    await page
      .getByRole("button", { name: "Choose a file from the secrets folder" })
      .click();
    await expect
      .element(
        page.getByText(
          "so your signing key stays in your folder. To keep it somewhere else, mount a separate folder as JOB_SECRETS_DIR, create your signing key file there with the command below for your system, with NAME your name and FILE the file's name, and start the console again.",
        ),
      )
      .toBeInTheDocument();
  });

  test("with a file picked, names that file and offers the default back", async () => {
    stubSigningApi({
      responses: [{ body: okBody({ identityFileName: PICKED_IDENTITY }) }],
      secretsConfigured: false,
    });
    await renderCard(
      IDENTITY,
      undefined,
      {
        ...SIGNED_DRAFT,
        identityLocation: { mount: "secrets", subPath: [PICKED_IDENTITY] },
      },
      undefined,
      { ...SEPARATE_MOUNT_RENDEZVOUS, signingFolderIdentity: ACCOUNT_KEY },
    );
    await page.getByRole("button", { name: "Show my fingerprint" }).click();
    await expect
      .element(page.getByText("Your signing key was"))
      .toMatchTextContent(`(${PICKED_IDENTITY} in your secrets folder).`);
    expect(shown()).toContain(`In use:secrets / ${PICKED_IDENTITY}`);

    await page.getByRole("button", { name: "Use the default" }).click();
    expect(latestDraft.identityLocation).toBeUndefined();
    await page
      .getByRole("button", { name: "Choose a file from the secrets folder" })
      .click();
    await expect
      .element(
        page.getByText(
          `This console has no separate secrets folder to browse, so your signing key stays in ${ACCOUNT_FOLDER}. To keep it somewhere else,`,
        ),
      )
      .toBeInTheDocument();
  });
});

describe("ReceiptsCard: a request that resolves while the operator edits", () => {
  test("merges the fingerprint into the draft the operator has by then", async () => {
    const gate = createGate();
    stubSigningApi({ gates: [gate.promise] });
    await renderCard();
    await chooseCertificateMode();
    // The child is still running; the operator keeps authoring beside it.
    await userEvent.fill(retentionNote(), NOTE);
    gate.settle();

    await expect
      .element(page.getByLabelText("Your signing key fingerprint"))
      .toMatchTextContent(FINGERPRINT);
    await expect.element(retentionNote()).toHaveValue(NOTE);
    expect(latestDraft.retentionDisposition).toBe(NOTE);
    expect(latestDraft.ownFingerprint).toBe(FINGERPRINT);
  });

  test("never resurrects a mode the operator switched away from", async () => {
    const gate = createGate();
    const stub = stubSigningApi({ gates: [gate.promise] });
    await renderCard();
    await chooseCertificateMode();
    await vi.waitFor(() => expect(stub.bodies).toHaveLength(1));
    await userEvent.selectOptions(modeSelect(), "none");
    gate.settle();
    await drainSettledResponse();

    await expect.element(modeSelect()).toHaveValue("none");
    expect(latestDraft.mode).toBe("none");
    expect(latestDraft.ownFingerprint).toBeUndefined();
    expect(app.container.textContent).not.toContain(FINGERPRINT);

    // Returning re-asks the console rather than showing a value the switch
    // discarded.
    await chooseCertificateMode();
    await expect
      .element(page.getByLabelText("Your signing key fingerprint"))
      .toMatchTextContent(FINGERPRINT);
    expect(stub.bodies).toHaveLength(2);
  });

  test("never attaches a fingerprint read at a location the operator moved from", async () => {
    const gate = createGate();
    const stub = stubSigningApi({
      gates: [gate.promise],
      secretsEntries: [{ name: PICKED_IDENTITY, kind: "file" }],
    });
    await renderCard();
    await chooseCertificateMode();
    await vi.waitFor(() => expect(stub.bodies).toHaveLength(1));
    await pickIdentityLocation(PICKED_IDENTITY);
    gate.settle();
    await drainSettledResponse();

    expect(latestDraft.identityLocation).toEqual({
      mount: "secrets",
      subPath: [PICKED_IDENTITY],
    });
    expect(latestDraft.ownFingerprint).toBeUndefined();
    expect(app.container.textContent).not.toContain(FINGERPRINT);
    await expect
      .element(page.getByRole("button", { name: "Show my fingerprint" }))
      .toBeEnabled();
  });
});

describe("ReceiptsCard: a failed request", () => {
  test("says no key was made in a shared folder, and where to give it one of its own", async () => {
    stubSigningApi({ responses: [{ body: { status: "sharedFolder" } }] });
    await renderCard();
    await chooseCertificateMode();
    await expect
      .element(
        page.getByText(
          `${SHARED_FOLDER_FAILURE} Mount a folder of its own, one your partner does not sync, at /run/signing, and start the console again, then create the key.`,
        ),
      )
      .toBeInTheDocument();
  });

  test("says another open exchange shares the folder, and to discard that one", async () => {
    stubSigningApi({ responses: [{ body: { status: "openExchange" } }] });
    await renderCard();
    await chooseCertificateMode();
    await expect
      .element(
        page.getByText(
          "The console did not make a signing key. Another exchange is still open on this console, and it shares your working folder with your partner, who could read the key and sign as you. Wait for that exchange to finish and discard it, then create the key.",
        ),
      )
      .toBeInTheDocument();
    expect(app.container.textContent).not.toContain(
      "start the console again, then create",
    );
  });

  test("names the folder it creates in when the location is the default", async () => {
    stubSigningApi({
      responses: [
        { body: { status: "refused" } },
        { body: { status: "timeout" } },
        { status: 500 },
      ],
    });
    await renderCard();
    await chooseCertificateMode();
    await expect
      .element(page.getByText(REFUSED_DEFAULT, { exact: false }))
      .toBeInTheDocument();
    expect(app.container.textContent).toContain(
      "Fix what you find and try again. The command below for your system " +
        "prints the reason.",
    );
    expectWorkingFolderCommandPerShell(
      app.container,
      " signing fingerprint --identity-file .alcove-signing-identity.json",
    );
    expect(app.container.textContent).not.toContain(" -it ");

    await createButton().click();
    await expect
      .element(
        page.getByText(
          "Creating the signing key took too long and was stopped.",
          { exact: false },
        ),
      )
      .toBeInTheDocument();

    await createButton().click();
    await expect
      .element(
        page.getByText("The signing key could not be created or read.", {
          exact: false,
        }),
      )
      .toBeInTheDocument();
  });

  test("names the picked file and a read of it when a location is picked", async () => {
    // The identity is then in the secrets mount, not the data root, and the
    // console only reads it -- so copy telling the operator to make that folder
    // writable and to re-run against it sends them to the wrong place, and
    // against the read-only mount the deployment guide recommends for it.
    stubSigningApi({
      secretsEntries: [{ name: PICKED_IDENTITY, kind: "file" }],
      responses: [
        { body: { status: "refused" } },
        { body: { status: "timeout" } },
        { status: 500 },
      ],
    });
    await renderCard(IDENTITY, undefined, SIGNED_DRAFT);
    await pickIdentityLocation(PICKED_IDENTITY);
    const showButton = page.getByRole("button", {
      name: "Show my fingerprint",
    });

    await showButton.click();
    await expect
      .element(page.getByText(REFUSED_PICKED, { exact: false }))
      .toBeInTheDocument();
    expect(app.container.textContent).toContain(
      "Check that file, or pick another one.",
    );
    expect(app.container.textContent).toContain(
      "The command below for your system, with FILE the file you picked, " +
        "prints the reason.",
    );
    const read = expectWorkingFolderCommandPerShell(
      app.container,
      " signing fingerprint --identity-file /path/to/your/secrets-folder/FILE",
    );
    expect(read.posix).toContain(
      '--mount "type=bind,src=/path/to/your/secrets-folder,' +
        'dst=/path/to/your/secrets-folder,readonly" ',
    );
    expect(read.windows).toContain(
      '--mount "type=bind,src=C:\\path\\to\\your\\secrets-folder,' +
        'dst=/path/to/your/secrets-folder,readonly" ',
    );
    expect(app.container.textContent).not.toContain("writable");
    // The alcove.yaml half stays: the child's working directory is the data
    // root whatever the identity's location, so that file is still the one it
    // can read.
    expect(app.container.textContent).toContain(
      "any alcove.yaml in your working folder is valid YAML",
    );

    await showButton.click();
    await expect
      .element(
        page.getByText(
          "Reading the signing key took too long and was stopped.",
          { exact: false },
        ),
      )
      .toBeInTheDocument();

    await showButton.click();
    await expect
      .element(
        page.getByText("The signing key could not be read. Try again.", {
          exact: false,
        }),
      )
      .toBeInTheDocument();
    expect(app.container.textContent).not.toContain(
      "could not be created or read",
    );
  });

  test("leaves no stale failure for the next visit to certificate mode", async () => {
    stubSigningApi({ responses: [{ status: 409 }, { body: okBody() }] });
    await renderCard();
    await chooseCertificateMode();
    await expect
      .element(page.getByText(BUSY_FAILURE, { exact: false }))
      .toBeInTheDocument();

    await userEvent.selectOptions(modeSelect(), "none");
    expect(app.container.textContent).not.toContain(BUSY_FAILURE);
    await userEvent.selectOptions(modeSelect(), "certificate");

    await expect
      .element(page.getByLabelText("Your signing key fingerprint"))
      .toMatchTextContent(FINGERPRINT);
    expect(app.container.textContent).not.toContain(BUSY_FAILURE);
  });
});

describe("ReceiptsCard: upgrading the signing identity", () => {
  const upgradeButton = () =>
    page.getByRole("button", { name: "Upgrade my signing key" });

  test("is offered only for an identity the console reports as upgradable", async () => {
    stubSigningApi({
      responses: [
        { body: okBody() },
        { body: okBody({ created: false, upgradable: true }) },
      ],
    });
    await renderCard();
    await chooseCertificateMode();
    await expect
      .element(page.getByLabelText("Your signing key fingerprint"))
      .toMatchTextContent(FINGERPRINT);
    await drainSettledResponse();
    expect(upgradeButton().query()).toBeNull();

    await page.getByRole("button", { name: "Show it again" }).click();
    await expect.element(upgradeButton()).toBeInTheDocument();
    expect(app.container.textContent).toContain(
      "Your signing key does not sign with ML-DSA-87.",
    );
  });

  test("runs the upgrade and shows both fingerprints and what to do next", async () => {
    const stub = stubSigningApi({
      responses: [
        { body: okBody({ created: false, upgradable: true }) },
        {
          body: okBody({
            created: false,
            fingerprint: UPGRADED,
            replacedFingerprint: FINGERPRINT,
          }),
        },
      ],
    });
    await renderCard();
    await chooseCertificateMode();

    await upgradeButton().click();

    await expect
      .element(page.getByLabelText("Your signing key fingerprint"))
      .toMatchTextContent(UPGRADED);
    expect(JSON.parse(stub.bodies[1])).toEqual({
      upgrade: true,
      sharedFolders: "console",
    });
    expect(app.container.textContent).toContain(
      `Replaced fingerprint: ${FINGERPRINT}. New fingerprint: ${UPGRADED}.`,
    );
    expect(app.container.textContent).toContain(
      "A partner who pinned the replaced fingerprint accepts the new one",
    );
    expect(app.container.textContent).toContain(
      "Delete every other copy of the replaced signing key file",
    );
    expect(latestDraft.ownFingerprint).toBe(UPGRADED);
    expect(upgradeButton().query()).toBeNull();
  });

  test("a refused upgrade names the command that prints the reason", async () => {
    stubSigningApi({
      responses: [
        { body: okBody({ created: false, upgradable: true }) },
        { body: { status: "refused" } },
      ],
    });
    await renderCard();
    await chooseCertificateMode();

    await upgradeButton().click();

    await expect
      .element(page.getByText("Your signing key was not upgraded"))
      .toBeInTheDocument();
    expectWorkingFolderCommandPerShell(
      app.container,
      "signing fingerprint --identity-file .alcove-signing-identity.json --upgrade",
    );
    expect(latestDraft.ownFingerprint).toBe(FINGERPRINT);
    expect(app.container.textContent).toContain(
      "upgrades it, or prints the reason it cannot",
    );
    expect(app.container.textContent).not.toContain("--export-certificate");
  });

  test.each([
    {
      status: "sharedFolder",
      says: "it is in your working folder, which this exchange shares with your partner, and the upgraded key would be too. The warning beside the button that starts this exchange says how to replace the key.",
    },
    {
      status: "openExchange",
      says: "Wait for that exchange to finish and discard it, then upgrade the key.",
    },
  ])(
    "an upgrade answering $status says why and keeps the fingerprint",
    async ({ status, says }) => {
      stubSigningApi({
        responses: [
          { body: okBody({ created: false, upgradable: true }) },
          { body: { status } },
        ],
      });
      await renderCard();
      await chooseCertificateMode();
      await upgradeButton().click();
      await expect.element(page.getByText(says)).toBeInTheDocument();
      expect(
        app.container.textContent.includes("The warning beside the button"),
      ).toBe(status === "sharedFolder");
      expect(latestDraft.ownFingerprint).toBe(FINGERPRINT);
    },
  );

  test.each(["error", "timeout"])(
    "an upgrade answering %s drops the fingerprint until the button is pressed",
    async (status) => {
      const stub = stubSigningApi({
        responses: [
          { body: okBody({ created: false, upgradable: true }) },
          { body: { status } },
          { body: okBody({ created: false, upgradable: true }) },
        ],
      });
      await renderCard();
      await chooseCertificateMode();

      await upgradeButton().click();

      await expect
        .element(
          page.getByText(
            "The console could not tell whether your signing key was " +
              "upgraded, so its fingerprint is no longer shown here. Run the " +
              "command below for your system: it upgrades your signing key if " +
              "that is still needed, or prints the reason it cannot. Then " +
              "show your fingerprint again before you send it to your partner.",
          ),
        )
        .toBeInTheDocument();
      await drainSettledResponse();
      expectWorkingFolderCommandPerShell(
        app.container,
        "signing fingerprint --identity-file .alcove-signing-identity.json --upgrade",
      );
      expect(app.container.textContent).not.toContain(FINGERPRINT);
      expect(app.container.textContent).not.toContain("Send your partner this");
      expect(upgradeButton().query()).toBeNull();
      expect(latestDraft.ownFingerprint).toBeUndefined();
      expect(latestDraft.boundIdentity).toBeUndefined();
      expect(stub.bodies).toHaveLength(2);

      await createButton().click();

      await expect
        .element(page.getByLabelText("Your signing key fingerprint"))
        .toMatchTextContent(FINGERPRINT);
      await expect.element(upgradeButton()).toBeInTheDocument();
      expect(stub.bodies).toHaveLength(3);
    },
  );

  test("a refused upgrade that asked for the export names the same command with the export", async () => {
    stubSigningApi({
      responses: [
        { body: okBody({ created: false, upgradable: true }) },
        { body: { status: "refused" } },
      ],
    });
    await renderCard(IDENTITY, undefined, SIGNED_DRAFT);
    await page.getByLabelText("Also write out my public certificate").click();
    await createButton().click();

    await upgradeButton().click();

    await expect
      .element(page.getByText("Your signing key was not upgraded"))
      .toBeInTheDocument();
    expectWorkingFolderCommandPerShell(
      app.container,
      "signing fingerprint --identity-file .alcove-signing-identity.json --upgrade " +
        "--export-certificate alcove-certificate.json",
    );
    expect(latestDraft.ownFingerprint).toBe(FINGERPRINT);
  });

  test("an upgrade that replaced the identity but failed its export shows the upgrade and the export command", async () => {
    const stub = stubSigningApi({
      responses: [
        { body: okBody({ created: false, upgradable: true }) },
        {
          body: okBody({
            created: false,
            fingerprint: UPGRADED,
            replacedFingerprint: FINGERPRINT,
            certificateExportFailed: true,
          }),
        },
      ],
    });
    await renderCard(IDENTITY, undefined, SIGNED_DRAFT);
    await page.getByLabelText("Also write out my public certificate").click();
    await createButton().click();

    await upgradeButton().click();

    await expect
      .element(page.getByLabelText("Your signing key fingerprint"))
      .toMatchTextContent(UPGRADED);
    expect(JSON.parse(stub.bodies[1])).toEqual({
      upgrade: true,
      sharedFolders: "console",
      exportCertificate: true,
    });
    expect(app.container.textContent).toContain(
      `Replaced fingerprint: ${FINGERPRINT}. New fingerprint: ${UPGRADED}.`,
    );
    expect(app.container.textContent).toContain(
      "Delete every other copy of the replaced signing key file",
    );
    expect(app.container.textContent).toContain(
      "Your public certificate was not exported.",
    );
    expect(app.container.textContent).not.toContain("was not upgraded");
    expectWorkingFolderCommandPerShell(
      app.container,
      "signing fingerprint --identity-file .alcove-signing-identity.json " +
        "--export-certificate alcove-certificate.json",
    );
    expect(latestDraft.ownFingerprint).toBe(UPGRADED);
  });

  test("at a picked location names the command, with the secrets folder writable", async () => {
    const stub = stubSigningApi({
      secretsEntries: [{ name: PICKED_IDENTITY, kind: "file" }],
      responses: [{ body: okBody({ created: false, upgradable: true }) }],
    });
    await renderCard(IDENTITY, undefined, SIGNED_DRAFT);
    await pickIdentityLocation(PICKED_IDENTITY);

    await page.getByRole("button", { name: "Show my fingerprint" }).click();

    await expect
      .element(page.getByText("Your signing key does not sign with ML-DSA-87."))
      .toBeInTheDocument();
    expect(upgradeButton().query()).toBeNull();
    const picked = expectWorkingFolderCommandPerShell(
      app.container,
      `signing fingerprint --identity-file /path/to/your/secrets-folder/${PICKED_IDENTITY} --upgrade`,
    );
    expect(picked.posix).toContain(
      '--mount "type=bind,src=/path/to/your/secrets-folder,' +
        'dst=/path/to/your/secrets-folder" ',
    );
    expect(app.container.textContent).not.toContain(
      "with FILE the file you picked",
    );
    expect(stub.bodies).toHaveLength(1);
  });

  test("at a picked location whose name the card shows escaped keeps FILE in the command", async () => {
    stubSigningApi({
      secretsEntries: [{ name: REORDERING_IDENTITY, kind: "file" }],
      responses: [{ body: okBody({ created: false, upgradable: true }) }],
    });
    await renderCard(IDENTITY, undefined, SIGNED_DRAFT);
    await pickIdentityLocation(REORDERING_IDENTITY_SHOWN);

    await page.getByRole("button", { name: "Show my fingerprint" }).click();

    await expect
      .element(page.getByText("Your signing key does not sign with ML-DSA-87."))
      .toBeInTheDocument();
    expectWorkingFolderCommandPerShell(
      app.container,
      "signing fingerprint --identity-file /path/to/your/secrets-folder/FILE --upgrade",
    );
    expect(app.container.textContent).toContain(
      "with FILE the file you picked",
    );
  });
});

describe("ReceiptsCard: the identity a configuration run in place signs with", () => {
  const inUse = () => page.getByTestId("signing-identity-location");

  test("a file naming none is told the run writes the identity in use into it", async () => {
    stubSigningApi();
    await renderCard(IDENTITY, { kind: "written" });
    await chooseCertificateMode();
    await expect
      .element(page.getByText(IN_PLACE_IDENTITY_WRITTEN_NOTICE))
      .toBeInTheDocument();
    await expect
      .element(inUse())
      .toHaveTextContent(IDENTITY_DEFAULT_LOCATION_LABEL);
    expect(app.container.textContent).not.toContain(
      IN_PLACE_IDENTITY_FILE_NOTICE,
    );
  });

  test("a file naming the identity in use shows it as any run does", async () => {
    stubSigningApi();
    await renderCard(IDENTITY, { kind: "console" });
    await chooseCertificateMode();
    await expect
      .element(inUse())
      .toHaveTextContent(IDENTITY_DEFAULT_LOCATION_LABEL);
    expect(app.container.textContent).not.toContain(
      IN_PLACE_IDENTITY_WRITTEN_NOTICE,
    );
    expect(app.container.textContent).not.toContain(
      IN_PLACE_IDENTITY_FILE_NOTICE,
    );
  });

  test("a file naming another identity shows its path in place of the console's, escaped", async () => {
    const stub = stubSigningApi();
    await renderCard(IDENTITY, {
      kind: "file",
      identityFile: "/home/operator/\u202eid.json",
    });
    await chooseCertificateMode();
    await expect
      .element(inUse())
      .toHaveTextContent("/home/operator/\\u202eid.json");
    await expect
      .element(page.getByText(IN_PLACE_IDENTITY_FILE_NOTICE))
      .toBeInTheDocument();
    expect(app.container.textContent).not.toContain("Your working folder");
    await drainSettledResponse();
    expect(stub.bodies).toEqual([]);
  });
});
