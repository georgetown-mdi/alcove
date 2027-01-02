/// <reference types="@vitest/browser-playwright/context" />
/// <reference types="vite/client" />

import {
  afterEach,
  beforeEach,
  describe,
  expect,
  onTestFinished,
  test,
  vi,
} from "vitest";
import { page, userEvent } from "vitest/browser";

import { createElement, useReducer, useState } from "react";

import "@mantine/core/styles.css";

import {
  computeCertificateFingerprint,
  parseSigningIdentity,
  serializeSigningIdentity,
} from "@alcove/signing/signingIdentity";

import {
  IDENTITY_LIST_FAILED_MESSAGE,
  MAKING_SIGNING_KEY,
  NO_SIGNING_IDENTITY_PROBLEM,
  SIGNED_RECEIPT_EFFECT,
  browserSigningFingerprint,
} from "@psi/browserSigning";
import { RECEIPT_DOWNLOAD_LABEL, RunDownloads } from "@exchange/RunSurface";
import {
  WEB_INVITER_SCREEN_INITIAL,
  webInviterScreenReducer,
} from "@web/webInviterScreenModel";
import {
  createSigningIdentity,
  deleteSigningIdentity,
  listSigningIdentities,
} from "@psi/signingIdentityStore";
import { AFTER_EVERY_LINE_MS } from "@components/useDeferredAnnouncement";
import { EXCHANGE_FILES_DEFAULT } from "@exchange/exchangeFilesModel";
import { SignedReceiptCard } from "@web/SignedReceiptCard";
import { WebReviewCreateSection } from "@web/WebReviewCreateSection";
import { editorFromCsv } from "@psi/inviterEditor";

import certVectorsRaw from "../../../../packages/testkit/vectors/signing-cert-vectors.json?raw";

import { createAppMount, flushPendingUpdates } from "./renderApp";
import { captureDownloads } from "./captureDownloads";
import { clickSettled } from "./collapsePanels";
import { listenForStatus } from "./spokenStatus";
import { lostContent } from "./reflowChecks";

import type * as SigningIdentityStore from "@psi/signingIdentityStore";
import type { AcquiredCsv } from "@psi/inviterEditor";
import type { BrowserSigningChoice } from "@psi/browserSigning";
import type { RunOutputs } from "@psi/runOutputs";
import type { SigningIdentity } from "@alcove/signing/signingIdentity";

/**
 * The hosted invite's signed-receipt setting on the browser transport, in
 * Chromium's IndexedDB: making, reusing and loading the identity that signs,
 * the party name its certificate fills, the one sentence a different name
 * gets, the one sentence a store that cannot be listed gets, and the receipt
 * and fingerprints a signed run offers. The screen's own
 * reducer holds the state, as on the invite screen.
 */

/** While `fails` is set, the card's listing of stored identities rejects, as
 * a store that cannot be read does; while `gate` is, it waits; while `entries`
 * is, it lists those. */
const listing = vi.hoisted(() => ({
  fails: false,
  entries: undefined as
    ReadonlyArray<SigningIdentityStore.SigningIdentityListing> | undefined,
  gate: undefined as Promise<void> | undefined,
}));

/** While set, making an identity waits for it. `started` counts the makes
 * asked for. */
const making = vi.hoisted(() => ({
  gate: undefined as Promise<void> | undefined,
  started: 0,
}));

/** While set, reading a loaded identity file waits for it, as a slow file
 * does. */
const loading = vi.hoisted(() => ({
  gate: undefined as Promise<void> | undefined,
  read: 0,
}));

vi.mock("@psi/signingIdentityStore", async (importOriginal) => {
  const actual = await importOriginal<typeof SigningIdentityStore>();
  return {
    ...actual,
    listSigningIdentities: async () => {
      await listing.gate;
      if (listing.fails)
        throw new Error("the identity store could not be opened");
      if (listing.entries !== undefined) return [...listing.entries];
      return await actual.listSigningIdentities();
    },
    createSigningIdentity: async (name: string) => {
      making.started += 1;
      await making.gate;
      return await actual.createSigningIdentity(name);
    },
    loadSigningIdentityFile: async (text: string) => {
      await loading.gate;
      const loaded = await actual.loadSigningIdentityFile(text);
      loading.read += 1;
      return loaded;
    },
  };
});

const csv: AcquiredCsv = {
  fileName: "clients.csv",
  sizeBytes: 1024,
  rawRows: [
    {
      client_id: "1",
      first_name: "Ann",
      last_name: "Lee",
      dob: "01/02/1990",
      ssn4: "1234",
    },
  ],
  columns: ["client_id", "first_name", "last_name", "dob", "ssn4"],
  rowCount: 1,
};

/** A checked-in identity file written outside this build, whose name is one
 * line, as a header states it. */
const loadable = (() => {
  const found = (
    JSON.parse(certVectorsRaw) as {
      vectors: Array<{ identityFile: SigningIdentity }>;
    }
  ).vectors.find(
    ({ identityFile }) => !identityFile.certificate.identity.includes("\n"),
  );
  if (found === undefined) throw new Error("no one-line identity vector");
  return found.identityFile;
})();

const RENAME = "Rename the party";
const MINT = "Stand in for a minted invitation";
const START_OVER = "Stand in for starting over";

/** The review step over the invite screen's reducer, with a control that
 * types another party name, as the name field does, and controls that stand
 * in for an invitation minted and for starting over. The signer the state
 * holds is shown, as the run reads it. */
function Harness() {
  const [state, dispatch] = useReducer(webInviterScreenReducer, undefined, () =>
    webInviterScreenReducer(
      { ...WEB_INVITER_SCREEN_INITIAL, name: "Dana Okafor" },
      {
        type: "file-acquired",
        acquired: csv,
        file: new File(["client_id\n1\n"], csv.fileName, { type: "text/csv" }),
        editor: editorFromCsv("Dana Okafor", csv),
        sanitizedPositions: [],
      },
    ),
  );
  const [minted, setMinted] = useState(false);
  if (state.editor === undefined) throw new Error("the harness read no file");
  return createElement(
    "div",
    null,
    createElement(
      "button",
      {
        type: "button",
        onClick: () => dispatch({ type: "name-changed", name: "Sam Rivera" }),
      },
      RENAME,
    ),
    createElement(
      "button",
      { type: "button", onClick: () => setMinted(true) },
      MINT,
    ),
    createElement(
      "button",
      { type: "button", onClick: () => setMinted(false) },
      START_OVER,
    ),
    createElement(
      "p",
      { "aria-label": "Signer in the run" },
      browserSigningFingerprint(state.browserSigning) ?? "none",
    ),
    createElement(WebReviewCreateSection, {
      editor: state.editor,
      csv,
      problems: [],
      minting: false,
      sftpSaveFilePreferred: false,
      exchangeFiles: EXCHANGE_FILES_DEFAULT,
      onExchangeFiles: () => undefined,
      browserSigning: state.browserSigning,
      browserSigningFixed: minted,
      onBrowserSigning: (choice) =>
        dispatch({ type: "browser-signing-chosen", choice }),
      onLifetime: () => undefined,
      onTransport: () => undefined,
      onUseCliForSftp: () => undefined,
      onRunHereForSftp: () => undefined,
      onReset: () => undefined,
      onCreate: () => undefined,
      onNavigate: () => undefined,
    }),
  );
}

const createButton = () =>
  page.getByRole("button", { name: "Create invitation" });

const makeButton = (name: string) =>
  page.getByRole("button", { name: `Make a new signing key for "${name}"` });

/** The card's header, which states the setting while the card is closed. */
const cardHeader = () => page.getByRole("button", { name: /^Signed receipt/ });

const signCheckbox = () =>
  page.getByRole("checkbox", { name: "Sign a receipt" });

/** Open the card and turn the signed receipt on. */
async function turnSigningOn(): Promise<void> {
  await clickSettled(cardHeader());
  await clickSettled(signCheckbox());
}

/** A promise a test settles, standing in for a slow store. */
function createGate(): { promise: Promise<void>; open: () => void } {
  let open = (): void => {};
  const promise = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { promise, open };
}

async function clearIdentities(): Promise<void> {
  for (const entry of await listSigningIdentities())
    await deleteSigningIdentity(
      entry.kind === "usable" ? entry.identity.fingerprint : entry.storedUnder,
    );
}

const app = createAppMount();

beforeEach(async () => {
  await clearIdentities();
  making.started = 0;
});

afterEach(async () => {
  listing.fails = false;
  listing.entries = undefined;
  listing.gate = undefined;
  making.gate = undefined;
  loading.gate = undefined;
  loading.read = 0;
  await flushPendingUpdates();
  app.unmount();
  await clearIdentities();
});

describe("the signed-receipt setting on the invite's review step", () => {
  const MAKES_KEY = /Turning this on makes your signing key/;

  test("says turning it on makes a key only where this browser holds none", async () => {
    app.render(createElement(Harness));
    await clickSettled(cardHeader());
    await expect.element(signCheckbox()).toHaveAccessibleDescription(MAKES_KEY);
    await clickSettled(signCheckbox());
    await expect
      .element(page.getByText('Made "Dana Okafor"'))
      .toBeInTheDocument();
    await expect
      .element(signCheckbox())
      .toHaveAccessibleDescription(SIGNED_RECEIPT_EFFECT);

    await clickSettled(signCheckbox());
    await expect.element(signCheckbox()).not.toBeChecked();
    await expect
      .element(signCheckbox())
      .toHaveAccessibleDescription(SIGNED_RECEIPT_EFFECT);
  });

  test("says nothing of making a key where the keys here could not be listed", async () => {
    listing.fails = true;
    app.render(createElement(Harness));
    await clickSettled(cardHeader());
    await flushPendingUpdates();
    await expect
      .element(signCheckbox())
      .toHaveAccessibleDescription(SIGNED_RECEIPT_EFFECT);
  });

  test("the proposal states a signed receipt and its effect while it is on", async () => {
    app.render(createElement(Harness));
    await expect.element(createButton()).toBeEnabled();
    const row = page.getByRole("row", { name: /^Signed receipt/ });
    expect(row.query()).toBeNull();
    await turnSigningOn();
    await expect.element(row).toMatchTextContent(SIGNED_RECEIPT_EFFECT);
    expect(row.getByRole("button").query()).toBeNull();
    await clickSettled(signCheckbox());
    await expect.element(row).not.toBeInTheDocument();
  });

  test("the button that makes a key shows its whole label on a phone", async () => {
    (await createSigningIdentity("County Health Dept")).file.discard();
    await page.viewport(320, 800);
    onTestFinished(() => page.viewport(1280, 800));
    const partyName = "Example State Department of Public Health";
    app.render(
      createElement(SignedReceiptCard, {
        choice: { kind: "on", identity: undefined },
        partyName,
        onChoice: () => undefined,
      }),
    );
    await clickSettled(cardHeader());
    const make = makeButton(partyName);
    await expect.element(make).toBeVisible();
    expect(lostContent(make.element())).toEqual([]);
  });

  test("turning it on with no identity here holds the create until one is made for the party name", async () => {
    const gate = createGate();
    making.gate = gate.promise;
    app.render(createElement(Harness));
    await expect.element(createButton()).toBeEnabled();
    await turnSigningOn();

    await expect.element(createButton()).toBeDisabled();
    await vi.waitFor(() => {
      expect(app.container.textContent).toContain(MAKING_SIGNING_KEY);
      expect(app.container.textContent).not.toContain(
        NO_SIGNING_IDENTITY_PROBLEM,
      );
    });

    gate.open();
    await expect
      .element(page.getByText('Made "Dana Okafor"'))
      .toBeInTheDocument();
    await expect.element(createButton()).toBeEnabled();
    const [made, ...others] = await listSigningIdentities();
    if (made.kind !== "usable") throw new Error("no identity was made");
    expect(others).toEqual([]);
    await expect
      .element(page.getByLabelText("Your fingerprint", { exact: true }))
      .toHaveTextContent(made.identity.fingerprint);

    const downloads = captureDownloads();
    try {
      await clickSettled(page.getByRole("button", { name: "Save to a file" }));
      await downloads.settled();
    } finally {
      downloads.restore();
    }
    expect(downloads.captured).toHaveLength(1);
    const written = await parseSigningIdentity(
      JSON.parse(downloads.captured[0].text),
    );
    expect(await computeCertificateFingerprint(written.certificate)).toBe(
      made.identity.fingerprint,
    );

    await clickSettled(cardHeader());
    await expect
      .element(cardHeader().getByText('Signed as "Dana Okafor"'))
      .toBeInTheDocument();

    await clickSettled(cardHeader());
    await clickSettled(page.getByRole("checkbox", { name: "Sign a receipt" }));
    await expect
      .element(page.getByRole("button", { name: "Save to a file" }))
      .not.toBeInTheDocument();
    await expect.element(createButton()).toBeEnabled();
    await clickSettled(cardHeader());
    await expect
      .element(cardHeader().getByText("Off", { exact: true }))
      .toBeInTheDocument();
  });

  test("chooses the one key under the party name, whatever other names are here", async () => {
    const own = await createSigningIdentity("Dana Okafor");
    own.file.discard();
    (await createSigningIdentity("County Health Dept")).file.discard();
    making.started = 0;
    app.render(createElement(Harness));
    await turnSigningOn();

    await expect
      .element(page.getByLabelText("Signer in the run"))
      .toHaveTextContent(own.identity.fingerprint);
    expect(making.started).toBe(0);
  });

  test("a key under another name waits to be picked, then fills the party name from its certificate, and a different name is one sentence that holds the create", async () => {
    const { identity, file } =
      await createSigningIdentity("County Health Dept");
    file.discard();
    making.started = 0;
    app.render(createElement(Harness));
    await turnSigningOn();

    const signAs = page.getByRole("combobox", { name: "Sign as" });
    await expect
      .element(page.getByRole("option", { name: /^County Health Dept/ }))
      .toBeInTheDocument();
    await expect.element(makeButton("Dana Okafor")).toBeEnabled();
    await expect.element(signAs).toHaveValue("");
    await expect
      .element(signAs)
      .toHaveAccessibleDescription(
        "Your partner sees the name on the key you choose.",
      );
    expect(app.container.textContent).toContain(NO_SIGNING_IDENTITY_PROBLEM);
    expect(making.started).toBe(0);

    await userEvent.selectOptions(signAs, identity.fingerprint);
    await expect.element(signAs).toHaveValue(identity.fingerprint);
    await expect.element(makeButton("County Health Dept")).toBeInTheDocument();
    expect(await listSigningIdentities()).toHaveLength(1);
    await expect.element(createButton()).toBeEnabled();

    await clickSettled(page.getByRole("button", { name: RENAME }));
    await expect
      .element(
        page
          .getByText(
            'A different name needs a new key: this one signs as "County Health Dept".',
          )
          .first(),
      )
      .toBeInTheDocument();
    await expect.element(createButton()).toBeDisabled();
    await expect.element(makeButton("Sam Rivera")).toBeInTheDocument();
  });

  test("once an invitation is minted the identity is shown and cannot be changed, and starting over makes it editable again", async () => {
    const first = await createSigningIdentity("County Health Dept");
    first.file.discard();
    const second = await createSigningIdentity("County Health Dept");
    second.file.discard();
    app.render(createElement(Harness));
    await turnSigningOn();
    await userEvent.selectOptions(
      page.getByRole("combobox", { name: "Sign as" }),
      first.identity.fingerprint,
    );
    const signer = () => page.getByLabelText("Signer in the run");
    await expect
      .element(signer())
      .toHaveTextContent(first.identity.fingerprint);
    await expect
      .element(page.getByRole("combobox", { name: "Sign as" }))
      .toBeEnabled();
    await expect.element(makeButton("County Health Dept")).toBeEnabled();

    await clickSettled(page.getByRole("button", { name: MINT }));
    await expect
      .element(page.getByRole("combobox", { name: "Sign as" }))
      .toBeDisabled();
    await expect
      .element(page.getByRole("checkbox", { name: "Sign a receipt" }))
      .toBeDisabled();
    await expect
      .element(makeButton("County Health Dept"))
      .not.toBeInTheDocument();
    await expect
      .element(
        page.getByRole("button", { name: "Load a signing key from a file" }),
      )
      .not.toBeInTheDocument();
    await expect
      .element(page.getByLabelText("Your fingerprint", { exact: true }))
      .toHaveTextContent(first.identity.fingerprint);
    await expect
      .element(signer())
      .toHaveTextContent(first.identity.fingerprint);

    await clickSettled(page.getByRole("button", { name: START_OVER }));
    await userEvent.selectOptions(
      page.getByRole("combobox", { name: "Sign as" }),
      second.identity.fingerprint,
    );
    await expect
      .element(signer())
      .toHaveTextContent(second.identity.fingerprint);
  });

  test("a file load that finishes after an invitation is minted leaves the backup file offer and the chosen identity in place", async () => {
    app.render(createElement(Harness));
    await turnSigningOn();
    await expect
      .element(page.getByText('Made "Dana Okafor"'))
      .toBeInTheDocument();
    const [made] = await listSigningIdentities();
    if (made.kind !== "usable") throw new Error("no identity was made");
    const signer = () => page.getByLabelText("Signer in the run");
    await expect.element(signer()).toHaveTextContent(made.identity.fingerprint);

    let release: () => void = () => undefined;
    loading.gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    await userEvent.upload(
      page.elementLocator(
        document.querySelector('input[type="file"]') as HTMLElement,
      ),
      new File(
        [serializeSigningIdentity(loadable)],
        "alcove-signing-identity.json",
      ),
    );
    await clickSettled(page.getByRole("button", { name: MINT }));
    release();
    await vi.waitFor(() => expect(loading.read).toBe(1));
    await flushPendingUpdates();

    await expect
      .element(page.getByRole("button", { name: "Save to a file" }))
      .toBeInTheDocument();
    await expect.element(signer()).toHaveTextContent(made.identity.fingerprint);
  });

  test("a store that cannot be listed says so in one sentence, and a new identity can still be made", async () => {
    listing.fails = true;
    app.render(createElement(Harness));
    await turnSigningOn();

    await expect
      .element(page.getByText(IDENTITY_LIST_FAILED_MESSAGE))
      .toBeInTheDocument();
    await flushPendingUpdates();
    expect(making.started).toBe(0);
    await expect
      .element(
        page.getByRole("button", { name: "Load a signing key from a file" }),
      )
      .toBeEnabled();

    listing.fails = false;
    await clickSettled(makeButton("Dana Okafor"));
    await expect
      .element(page.getByText('Made "Dana Okafor"'))
      .toBeInTheDocument();
    await expect.element(createButton()).toBeEnabled();
    await expect
      .element(page.getByText(IDENTITY_LIST_FAILED_MESSAGE))
      .not.toBeInTheDocument();
  });

  test("with several identities under the party name, chooses none and makes none", async () => {
    for (const name of ["Dana Okafor", "Dana Okafor"])
      (await createSigningIdentity(name)).file.discard();
    making.started = 0;
    const gate = createGate();
    listing.gate = gate.promise;
    app.render(createElement(Harness));
    await turnSigningOn();
    gate.open();

    await vi.waitFor(() =>
      expect(
        page.getByRole("option", { name: /^Dana Okafor/ }).elements(),
      ).toHaveLength(2),
    );
    await expect.element(makeButton("Dana Okafor")).toBeEnabled();
    await expect
      .element(page.getByRole("combobox", { name: "Sign as" }))
      .toHaveValue("");
    expect(making.started).toBe(0);
  });

  test("with only keys that cannot be used, says so and makes none", async () => {
    listing.entries = [{ kind: "unusable", storedUnder: "N".repeat(43) }];
    app.render(createElement(Harness));
    await turnSigningOn();

    await expect
      .element(
        page.getByText(
          "The signing keys in this browser cannot be used. Make a new one, or load one from its file.",
        ),
      )
      .toBeInTheDocument();
    await expect.element(makeButton("Dana Okafor")).toBeEnabled();
    expect(making.started).toBe(0);
  });

  test.for(["", "   "])(
    "with a blank party name (%j), makes none and shows no error",
    async (partyName) => {
      function Card() {
        const [choice, setChoice] = useState<BrowserSigningChoice>({
          kind: "off",
        });
        return createElement(SignedReceiptCard, {
          choice,
          partyName,
          onChoice: setChoice,
        });
      }
      app.render(createElement(Card));
      await turnSigningOn();

      await expect
        .element(
          page.getByRole("button", { name: "Load a signing key from a file" }),
        )
        .toBeEnabled();
      await flushPendingUpdates();
      await expect.element(signCheckbox()).toBeChecked();
      expect(page.getByRole("alert").query()).toBeNull();
      expect(making.started).toBe(0);
    },
  );

  test("turned off while the identities are still being listed, makes none", async () => {
    const gate = createGate();
    listing.gate = gate.promise;
    app.render(createElement(Harness));
    await turnSigningOn();
    await clickSettled(signCheckbox());
    gate.open();
    await vi.waitFor(async () =>
      expect(await listSigningIdentities()).toEqual([]),
    );
    await flushPendingUpdates();

    expect(making.started).toBe(0);
    await expect.element(signCheckbox()).not.toBeChecked();
  });

  test("turned off while an identity is being made stays off, and turned on again uses that one", async () => {
    const gate = createGate();
    making.gate = gate.promise;
    app.render(createElement(Harness));
    await turnSigningOn();
    await vi.waitFor(() => expect(making.started).toBe(1));
    await clickSettled(signCheckbox());
    await clickSettled(signCheckbox());
    await clickSettled(signCheckbox());
    gate.open();
    await vi.waitFor(async () =>
      expect(await listSigningIdentities()).toHaveLength(1),
    );
    await flushPendingUpdates();
    await expect.element(signCheckbox()).not.toBeChecked();
    await expect
      .element(page.getByLabelText("Signer in the run"))
      .toHaveTextContent("none");

    await clickSettled(signCheckbox());
    const [made] = await listSigningIdentities();
    if (made.kind !== "usable") throw new Error("no identity was made");
    await expect
      .element(page.getByLabelText("Signer in the run"))
      .toHaveTextContent(made.identity.fingerprint);
    expect(making.started).toBe(1);
  });

  test("an identity loaded from a file signs, under the name its certificate states", async () => {
    app.render(createElement(Harness));
    await turnSigningOn();
    await expect
      .element(
        page.getByRole("button", { name: "Load a signing key from a file" }),
      )
      .toBeEnabled();

    await userEvent.upload(
      page.elementLocator(
        document.querySelector('input[type="file"]') as HTMLElement,
      ),
      new File(
        [serializeSigningIdentity(loadable)],
        "alcove-signing-identity.json",
      ),
    );
    const name = loadable.certificate.identity;
    await expect.element(makeButton(name)).toBeInTheDocument();
    await expect
      .element(page.getByLabelText("Your fingerprint", { exact: true }))
      .toHaveTextContent(
        await computeCertificateFingerprint(loadable.certificate),
      );
    await expect.element(createButton()).toBeEnabled();
    await clickSettled(cardHeader());
    await expect
      .element(cardHeader().getByText(`Signed as "${name}"`))
      .toBeInTheDocument();
  });
});

describe("a new signing key", () => {
  const MADE =
    'The signing key "Dana Okafor" was made. To use it outside this browser, save it to a file. You can only do this now.';
  const READY = "Ready to create the invitation.";

  /** The status regions that hold a text, as they stand. */
  const spokenNow = () =>
    page
      .getByRole("status")
      .elements()
      .map(({ textContent }) => textContent)
      .filter((text) => text !== "");

  test("is said last, after the review's lines, and a second key of the same name again, with the focus kept", async () => {
    app.render(createElement(Harness));
    await expect.element(createButton()).toBeEnabled();
    const said = listenForStatus();
    await turnSigningOn();
    await expect
      .poll(() => said.heard())
      .toEqual(expect.arrayContaining([MADE]));
    expect(said.heard().slice(-3)).toEqual([MAKING_SIGNING_KEY, READY, MADE]);

    const before = said.heard().length;
    const gate = createGate();
    making.gate = gate.promise;
    await userEvent.click(makeButton("Dana Okafor"));
    gate.open();
    await expect.poll(() => spokenNow()).toEqual([READY]);
    await expect.poll(() => said.heard().slice(before)).toEqual([MADE]);
    await expect.element(makeButton("Dana Okafor")).toHaveFocus();
    expect(await listSigningIdentities()).toHaveLength(2);
    said.stop();
  });

  test("whose make fails says nothing again of the key made before it", async () => {
    app.render(createElement(Harness));
    await turnSigningOn();
    await expect.poll(() => spokenNow()).toContain(MADE);
    const said = listenForStatus();
    const full = Promise.reject<void>(new Error("the store is full"));
    full.catch(() => undefined);
    making.gate = full;
    await userEvent.click(makeButton("Dana Okafor"));
    await expect
      .element(page.getByText("The signing key was not added", { exact: true }))
      .toBeInTheDocument();
    await new Promise((resolve) =>
      setTimeout(resolve, 2 * AFTER_EVERY_LINE_MS),
    );
    expect(said.heard()).not.toContain(MADE);
    said.stop();
  });
});

describe("a signed run's downloads", () => {
  test("offer the receipt and list both fingerprints", async () => {
    const receiptUrl = URL.createObjectURL(
      new Blob(["{}"], { type: "application/json" }),
    );
    const outputs: RunOutputs = {
      kind: "matched",
      resultsUrl: "blob:results",
      matchedRecordCount: 1,
      receipt: {
        receiptUrl,
        receiptFileName: "alcove-receipt-2026-07-08T14-32-00-000Z.json",
        ownFingerprint: "A".repeat(43),
        partnerFingerprint: "B".repeat(43),
      },
    };
    app.render(createElement(RunDownloads, { outputs }));

    const link = page.getByRole("link", { name: RECEIPT_DOWNLOAD_LABEL });
    await expect
      .element(link)
      .toHaveAttribute(
        "download",
        "alcove-receipt-2026-07-08T14-32-00-000Z.json",
      );
    await expect.element(link).toHaveAttribute("href", receiptUrl);
    await expect
      .element(page.getByText("Your fingerprint"))
      .toBeInTheDocument();
    await expect.element(page.getByText("A".repeat(43))).toBeInTheDocument();
    await expect
      .element(page.getByText("Your partner's fingerprint"))
      .toBeInTheDocument();
    await expect.element(page.getByText("B".repeat(43))).toBeInTheDocument();
    URL.revokeObjectURL(receiptUrl);
  });
});
