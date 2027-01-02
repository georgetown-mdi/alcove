/// <reference types="@vitest/browser-playwright/context" />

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

import { createElement } from "react";

import {
  SIGNED_RECEIPT_V2_VERSION,
  SIGNED_RECEIPT_VERSION,
  serializeDualSignedRecord,
  signReceiptBlock,
  signReceiptContent,
} from "@alcove/records/signedReceipt";
import {
  buildExchangeRecord,
  exchangeRecordWithoutTerms,
  serializeExchangeRecord,
  serializeVerificationKeys,
} from "@alcove/records/exchangeRecord";
import {
  computeCertificateFingerprint,
  generateSigningIdentity,
  signingKeyHandleFromIdentity,
} from "@alcove/signing/signingIdentity";
import { AGREED_TERMS_VERSION } from "@alcove/records/agreedTerms";

import {
  AFTER_FILE_DIALOG_MS,
  AFTER_FILE_NAMED_MS,
} from "@components/useDeferredAnnouncement";
import {
  FINGERPRINT_SOURCE_NOTE,
  OWN_FINGERPRINT_LABEL,
  PARTNER_FINGERPRINT_LABEL,
} from "@components/PartyFingerprintFields";
import {
  createSigningIdentity,
  deleteSigningIdentity,
  fingerprintStart,
  getSigningIdentity,
} from "@psi/signingIdentityStore";
import {
  runFilesStamp,
  writeRunRecordToWorkingFolder,
  writeRunResultsToWorkingFolder,
} from "@psi/managed/managedWorkingDirectory";
import { VerifyReceiptScreen } from "@web/VerifyReceiptScreen";
import styles from "@styles/app.module.css";

import { clickSettled, disclosurePanelMoving } from "./collapsePanels";
import { createAppMount, flushPendingUpdates } from "./renderApp";
import { expectConsole } from "./expectedConsole";
import { listenForStatus } from "./spokenStatus";
import { startPageTrace } from "./pageTrace";

import type {
  BuiltExchangeRecord,
  CommittedPayload,
  ExchangeRecord,
  VerificationKeys,
} from "@alcove/records/exchangeRecord";
import type {
  DualSignedRecord,
  ReceiptContent,
} from "@alcove/records/signedReceipt";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";

import type { AssociationTable } from "@alcove/linkage-terms/associationTable";

import type { PageTrace } from "./pageTrace";

/** Each fixture party's own name, held apart from the terms: `identity` is
 * optional there, so reading it back would type as possibly absent where these
 * bind a certificate to a party this suite knows is named. */
const LOCAL_IDENTITY = "Party A";
const PARTNER_IDENTITY = "Party B";

const LOCAL_TERMS: LinkageTerms = {
  version: "1.0.0",
  identity: LOCAL_IDENTITY,
  date: "2025-01-01",
  algorithm: "psi",
  linkageStrategy: "cascade",
  output: { expectsOutput: true, shareWithPartner: true },
  deduplicate: false,
  linkageFields: [{ name: "ssn", type: "ssn" }],
  linkageKeys: [{ name: "SSN", elements: [{ field: "ssn" }] }],
  payload: { send: [{ name: "dose" }] },
};
const PARTNER_TERMS: LinkageTerms = {
  ...LOCAL_TERMS,
  identity: PARTNER_IDENTITY,
  payload: { send: [{ name: "clinic" }] },
};

const localPayloadSent: CommittedPayload = {
  columns: ["dose"],
  rows: [["10mg"], ["20mg"]],
};
const partnerPayloadReceived: CommittedPayload = {
  columns: ["clinic"],
  rows: [["north"], ["south"]],
};
const associationTable: AssociationTable = [
  [0, 1],
  [1, 0],
];

const INPUT_CSV = "pid,dose\nP0,10mg\nP1,20mg\n";
const RESULT_CSV = "pid,partner_row,clinic\nP0,1,south\nP1,0,north\n";

// The run binder this fixture's record and the signed receipt below both have,
// so the two artifacts pair as one run. A caller passes another value to stand in
// for a different run of the same exchange.
const RECEIPT_BINDER = "YmluZGVy";

async function buildFixture(
  receiptBinder = RECEIPT_BINDER,
): Promise<BuiltExchangeRecord> {
  return buildExchangeRecord({
    localTerms: LOCAL_TERMS,
    partnerTerms: PARTNER_TERMS,
    contributedLinkageFields: ["ssn"],
    outcome: "completed",
    certificateMismatchObserved: false,
    recordsExposed: 2,
    localPayloadSent,
    partnerPayloadReceived,
    associationTable,
    createdAt: "2026-01-02T03:04:05.000Z",
    receiptBinder,
  });
}

// The same exchange with a partner column whose name and values hold
// semicolons: the result is still written with commas, but every line of it
// has more semicolons than commas, so detection reads it by semicolon.
const SEMICOLON_COLUMN = "clinic;ward;bed;room";
const SEMICOLON_PARTNER_TERMS: LinkageTerms = {
  ...PARTNER_TERMS,
  payload: { send: [{ name: SEMICOLON_COLUMN }] },
};
const SEMICOLON_RESULT_CSV =
  `pid,partner_row,${SEMICOLON_COLUMN}\n` +
  "P0,1,south;b;2;y\nP1,0,north;a;1;x\n";

async function buildSemicolonFixture(): Promise<{
  record: ExchangeRecord;
  keys: VerificationKeys;
}> {
  return buildExchangeRecord({
    localTerms: LOCAL_TERMS,
    partnerTerms: SEMICOLON_PARTNER_TERMS,
    contributedLinkageFields: ["ssn"],
    outcome: "completed",
    certificateMismatchObserved: false,
    recordsExposed: 2,
    localPayloadSent,
    partnerPayloadReceived: {
      columns: [SEMICOLON_COLUMN],
      rows: [["north;a;1;x"], ["south;b;2;y"]],
    },
    associationTable,
    createdAt: "2026-01-02T03:04:05.000Z",
    receiptBinder: RECEIPT_BINDER,
  });
}

// A signed receipt over the same exchange the fixture above describes: this
// party holds the initiator's slot, the partner the responder's, and the receipt
// content has that record's agreed-terms hash. `partnerTerms` fills the unsigned
// envelope, which a holder may equally have stripped -- the default here.
async function buildSignedFixture(
  record: ExchangeRecord,
  partnerTerms?: LinkageTerms,
): Promise<{
  signed: DualSignedRecord;
  ourFingerprint: string;
  partnerFingerprint: string;
}> {
  const us = await generateSigningIdentity(LOCAL_IDENTITY);
  const partner = await generateSigningIdentity(PARTNER_IDENTITY);
  const content: ReceiptContent = {
    termsHash: record.termsHash,
    initiatorToResponderPayload: "aTJyUGF5bG9hZA",
    responderToInitiatorPayload: "cjJpUGF5bG9hZA",
    binder: RECEIPT_BINDER,
  };
  return {
    signed: {
      version: SIGNED_RECEIPT_VERSION,
      content,
      initiator: {
        certificate: us.certificate,
        signature: await signReceiptContent(
          await signingKeyHandleFromIdentity(us),
          content,
          "initiator",
        ),
      },
      responder: {
        certificate: partner.certificate,
        signature: await signReceiptContent(
          await signingKeyHandleFromIdentity(partner),
          content,
          "responder",
        ),
      },
      ...(partnerTerms === undefined ? {} : { partnerTerms }),
    },
    ourFingerprint: await computeCertificateFingerprint(us.certificate),
    partnerFingerprint: await computeCertificateFingerprint(
      partner.certificate,
    ),
  };
}

function jsonFile(name: string, content: string): File {
  return new File([content], name, { type: "application/json" });
}
function csvFile(name: string, content: string): File {
  return new File([content], name, { type: "text/csv" });
}
/** A file typed as Windows types an .xls. */
function xlsFile(name: string, content: BlobPart): File {
  return new File([content], name, { type: "application/vnd.ms-excel" });
}
const OLE_BYTES = new Uint8Array([
  0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0,
]);
/** `record` as an earlier version wrote it, without the terms, which its run
 * saved in a file beside it ({@link agreedTermsFile}). */
function versionOneFile(name: string, record: ExchangeRecord): File {
  return jsonFile(name, JSON.stringify(exchangeRecordWithoutTerms(record)));
}
/** The file an earlier version's run saved both parties' terms in. */
function agreedTermsFile(name: string, partnerTerms = PARTNER_TERMS): File {
  return jsonFile(
    name,
    JSON.stringify({
      version: AGREED_TERMS_VERSION,
      localTerms: LOCAL_TERMS,
      partnerTerms,
    }),
  );
}

/** Holds every read of a file of this name, from here until the returned
 * function is called. */
function holdReads(name: string): () => void {
  let release = (): void => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const realText = Blob.prototype.text;
  const textSpy = vi.spyOn(Blob.prototype, "text").mockImplementation(function (
    this: Blob,
  ) {
    const read = realText.call(this);
    return this instanceof File && this.name === name
      ? held.then(() => read)
      : read;
  });
  onTestFinished(() => {
    textSpy.mockRestore();
  });
  return release;
}

/** Holds every digest, which each run computes, from here until the returned
 * function is called. */
function holdDigests(): () => void {
  let release = (): void => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const digest = crypto.subtle.digest.bind(crypto.subtle);
  const digestSpy = vi
    .spyOn(crypto.subtle, "digest")
    .mockImplementation((...given) => held.then(() => digest(...given)));
  onTestFinished(() => {
    digestSpy.mockRestore();
  });
  return release;
}

const CLEARED_AGREED_TERMS =
  "Other files on this page were cleared: Agreed terms. Choose them again if you need them.";

/** Loads the agreed terms and then the record, which clears them, and waits
 * until both choices are spoken. */
async function loadRecordOverAgreedTerms(record: ExchangeRecord) {
  await mountVerifyScreen();
  const listening = listenForStatus();
  onTestFinished(() => listening.stop());
  const said = () => listening.heard();
  await uploadTo("Agreed terms", agreedTermsFile("x.terms.json"));
  await expect.poll(said).toEqual(["You chose x.terms.json."]);
  await uploadAt(0, jsonFile("rec.json", serializeExchangeRecord(record)));
  await expect
    .poll(said)
    .toEqual([
      "You chose x.terms.json.",
      `You chose rec.json. ${CLEARED_AGREED_TERMS}`,
    ]);
  return said;
}

/** Chooses another record under the name of the one on screen, past the upload
 * helper's wait for a card of a new name. */
async function chooseRecordAgain(record: ExchangeRecord): Promise<void> {
  await userEvent.upload(
    page.elementLocator(document.querySelectorAll('input[type="file"]')[0]),
    jsonFile("rec.json", serializeExchangeRecord(record)),
  );
}

/** Long enough for a choice to be spoken, were its file read. */
const pastTheDialogWait = () =>
  new Promise((resolve) => setTimeout(resolve, AFTER_FILE_DIALOG_MS + 200));

const app = createAppMount();

// A chosen-file card renders beside the dropzone that took the file, under the
// parent the two share, so a settle signal is read from that region alone: a
// card some other dropzone holds says nothing about this upload.
function fileCardRegion(input: Element): Element {
  const region = input.closest(`.${styles.dropzone}`)?.parentElement;
  if (region === null || region === undefined)
    throw new Error("no dropzone encloses this file input");
  return region;
}

// Wait for the chosen-file card, not the upload event, to know the upload
// settled: the card commits in the same render pass as the state update a
// Verify click depends on, and the check below confirms it is this upload's
// own card. The input itself is polled for, rather than read once, because a
// disclosure panel's inputs enter the DOM only on a commit Mantine's Collapse
// defers.
async function uploadFile(
  findInput: () => Element | null,
  file: File,
): Promise<void> {
  await expect
    .poll(() => findInput() !== null, {
      message: `no file input to take '${file.name}' appeared`,
    })
    .toBe(true);
  const input = findInput();
  if (input === null)
    throw new Error(`the file input for '${file.name}' left the DOM`);
  // Resolved per call: a parse alert appearing or clearing re-indexes the
  // dropzone among its siblings, so a region locator built once goes stale.
  const cardsNamingFile = () =>
    page
      .elementLocator(fileCardRegion(input))
      .getByText(file.name, { exact: true })
      .elements().length;
  if (cardsNamingFile() > 0)
    throw new Error(
      `re-uploading '${file.name}' would make the settle-wait vacuous; use a distinct filename`,
    );
  await userEvent.upload(page.elementLocator(input), file);
  await expect
    .poll(cardsNamingFile, {
      message: `no chosen-file card named '${file.name}' after the upload`,
    })
    .toBeGreaterThan(0);
  trace?.mark(`the chosen-file card for '${file.name}' shown`);
}

// The Mantine Dropzone renders a hidden file input; the page's dropzones appear
// in DOM order (record, keys, agreed terms, then the two re-supply CSVs once
// the section is open).
async function uploadAt(index: number, file: File): Promise<void> {
  await uploadFile(() => {
    const inputs = document.querySelectorAll('input[type="file"]');
    return index < inputs.length ? inputs[index] : null;
  }, file);
}

// The signed leg's dropzones are addressed by their label rather than by index:
// how many inputs precede them depends on which disclosure panels are mounted,
// and Mantine's Collapse decides that from motion preference and environment
// (see DisclosureSection).
async function uploadTo(label: string, file: File): Promise<void> {
  await uploadFile(
    () => document.querySelector(`input[type="file"][aria-label^="${label}"]`),
    file,
  );
}

// The page mounts its dropzones after the first render; wait for the heading so
// the file inputs exist before the first upload.
async function mountVerifyScreen() {
  app.render(createElement(VerifyReceiptScreen));
  await expect
    .element(page.getByRole("heading", { level: 1 }))
    .toMatchTextContent("Verify an exchange record");
  trace?.mark("the verify screen mounted");
}

// A failure here also reports what the page did, in order with the times: the
// user events, the Verify buttons a run disables while it reads, and the
// verdict region. A verdict that never appears then shows whether its run
// never started, was still reading, or ended without one.
let trace: PageTrace | undefined;

beforeEach(() => {
  trace = startPageTrace({
    buttons: (button) => button.textContent.trim().startsWith("Verify"),
    region: '[data-testid="verdict"]',
  });
});

afterEach(async ({ task }) => {
  const account = trace?.stop();
  trace = undefined;
  // Every parse and every verify run on this screen resolves asynchronously,
  // and a disclosure the test opened commits its panel later still, so an
  // unmount taken straight after a test can interleave with a render.
  await flushPendingUpdates();
  app.unmount();
  // vitest takes no annotation once a test has failed, and a hook's error is
  // reported with the test.
  if (task.result?.state === "fail" && account !== undefined)
    throw new Error(account);
});

// A joint run: the record's own verdict, whose standing note points the reader
// at the signed panel, and that signed panel beside it. Returns what a test
// needs to then edit one of the signed-leg inputs.
async function verifyRecordAndSignedRecord(): Promise<{
  record: ExchangeRecord;
  signed: DualSignedRecord;
}> {
  const { record, keys } = await buildFixture();
  const { signed, ourFingerprint, partnerFingerprint } =
    await buildSignedFixture(record);
  await mountVerifyScreen();

  await uploadAt(0, jsonFile("rec.json", serializeExchangeRecord(record)));
  await uploadAt(1, jsonFile("rec.keys.json", serializeVerificationKeys(keys)));
  await clickSettled(
    page.getByRole("button", {
      name: "Check the partner's signatures with the signed receipt",
    }),
  );
  await uploadTo(
    "Signed receipt",
    jsonFile("alcove-receipt-x.json", serializeDualSignedRecord(signed)),
  );
  await userEvent.fill(
    page.getByLabelText(PARTNER_FINGERPRINT_LABEL),
    partnerFingerprint,
  );
  await userEvent.fill(
    page.getByLabelText(OWN_FINGERPRINT_LABEL),
    ourFingerprint,
  );
  await clickSettled(
    page.getByRole("button", { name: "Verify with signed receipt" }),
  );

  await expect
    .element(page.getByTestId("verdict").getByText("Signed receipt verified"))
    .toBeInTheDocument();
  await expect
    .element(
      page
        .getByText("are checked below, against the signed receipt", {
          exact: false,
        })
        .first(),
    )
    .toBeInTheDocument();
  return { record, signed };
}

// Neither verdict survives an edit to a signed-leg input: the signed panel the
// edit invalidates, and the record verdict whose note points at that panel.
async function expectBothVerdictsGone() {
  await expect
    .element(page.getByTestId("verdict").getByText("Signed receipt verified"))
    .not.toBeInTheDocument();
  await expect
    .element(page.getByText("What was checked"))
    .not.toBeInTheDocument();
  await expect
    .element(
      page.getByText("are checked below, against the signed receipt", {
        exact: false,
      }),
    )
    .not.toBeInTheDocument();
}

/** Verify a fresh record and its keys with `input` and `result` re-supplied. */
async function verifyWithCsvs(input: File, result: File): Promise<void> {
  const { record, keys } = await buildFixture();
  await mountVerifyScreen();
  await uploadAt(0, jsonFile("rec.json", serializeExchangeRecord(record)));
  await uploadAt(1, jsonFile("rec.keys.json", serializeVerificationKeys(keys)));
  await clickSettled(
    page.getByRole("button", {
      name: "Re-supply your files to open the commitments",
    }),
  );
  await uploadAt(3, input);
  await uploadAt(4, result);
  await clickSettled(
    page.getByRole("button", { name: "Verify with these files" }),
  );
}

// The slowest full-suite run measured under container load (load average ~26
// on 10 cores) took 24 s for one test here; 40 s is a 1.7x margin over it.
describe("verify receipt screen", { timeout: 40_000 }, () => {
  test("full happy path: record + keys + re-supplied files reach a verified verdict", async () => {
    const { record, keys } = await buildFixture();
    await mountVerifyScreen();

    // Load the record and its keys.
    await uploadAt(
      0,
      jsonFile("alcove-record-x.json", serializeExchangeRecord(record)),
    );
    await uploadAt(
      1,
      jsonFile("alcove-record-x.keys.json", serializeVerificationKeys(keys)),
    );

    // A structure-only verify is incomplete (nothing re-supplied).
    await clickSettled(page.getByRole("button", { name: "Verify" }));
    await expect.element(page.getByText("Incomplete")).toBeInTheDocument();
    await expect
      .element(
        page
          .getByText("Supply the input and result files you kept", {
            exact: false,
          })
          .first(),
      )
      .toBeInTheDocument();

    // Open the re-supply section and load the input and result CSVs.
    await clickSettled(
      page.getByRole("button", {
        name: "Re-supply your files to open the commitments",
      }),
    );
    await uploadAt(3, csvFile("input.csv", INPUT_CSV));
    await uploadAt(4, csvFile("result.csv", RESULT_CSV));

    // Re-run with the re-supply: the verdict updates to verified.
    await clickSettled(
      page.getByRole("button", { name: "Verify with these files" }),
    );
    await expect.element(page.getByText("Verified")).toBeInTheDocument();
    await expect
      .element(page.getByText("Opened and matches").first())
      .toBeInTheDocument();
    await expect
      .element(page.getByText("Re-derives and matches"))
      .toBeInTheDocument();
  });

  test("the record of a run that ended early says so and asks for no result file", async () => {
    const { record, keys } = await buildExchangeRecord({
      localTerms: LOCAL_TERMS,
      partnerTerms: PARTNER_TERMS,
      contributedLinkageFields: ["ssn"],
      outcome: "receipt-swap-terminated",
      certificateMismatchObserved: true,
      recordsExposed: 2,
      resultSize: 2,
      localPayloadSent,
      partnerPayloadReceived: { columns: [], rows: [] },
      associationTable,
      createdAt: "2026-01-02T03:04:05.000Z",
    });
    await mountVerifyScreen();
    await uploadAt(0, jsonFile("rec.json", serializeExchangeRecord(record)));
    await uploadAt(
      1,
      jsonFile("rec.keys.json", serializeVerificationKeys(keys)),
    );
    await clickSettled(page.getByRole("button", { name: "Verify" }));

    const verdict = page.getByTestId("verdict");
    await expect.element(verdict.getByText("Incomplete")).toHaveFocus();
    await expect
      .element(
        verdict.getByRole("heading", {
          level: 2,
          name: "How the exchange ended",
        }),
      )
      .toBeInTheDocument();
    const shown = verdict.element().textContent;
    expect(shown).toContain("so it has no result file.");
    expect(shown).toContain("or who received the data.");
    expect(shown).toContain("This run has no result file to open");
    expect(shown).not.toContain("Supply the input and result files you kept");
  });

  test("a record with terms this version cannot read is checked short of them, and the page says so", async () => {
    const audit = await buildFixture();
    const raw = JSON.parse(serializeExchangeRecord(audit.record)) as {
      agreedTerms: { partnerTerms: Record<string, unknown> };
    };
    raw.agreedTerms.partnerTerms.laterMember = "x";
    await mountVerifyScreen();
    await uploadAt(0, jsonFile("rec.json", JSON.stringify(raw)));
    await uploadAt(
      1,
      jsonFile("rec.keys.json", serializeVerificationKeys(audit.keys)),
    );
    await clickSettled(page.getByRole("button", { name: "Verify" }));

    const verdict = page.getByTestId("verdict");
    await expect.element(verdict.getByText("Incomplete")).toHaveFocus();
    const shown = verdict.element().textContent;
    expect(shown).toContain("The terms in the exchange record: Not checked");
    expect(shown).toContain(
      "This version of Alcove cannot read the partner's terms in the record",
    );
    expect(shown).not.toContain("laterMember");
  });

  test("verifies the files a recurring run left in its working folder", async () => {
    const audit = await buildFixture();
    const root = await navigator.storage.getDirectory();
    const folder = await root.getDirectoryHandle("verify-run-files", {
      create: true,
    });
    onTestFinished(() =>
      root.removeEntry("verify-run-files", { recursive: true }),
    );
    const exchange = { label: "Riverbend", workingDirectoryHandle: folder };
    expect(await writeRunRecordToWorkingFolder(exchange, audit)).toMatchObject({
      kind: "written",
    });
    expect(
      await writeRunResultsToWorkingFolder(
        exchange,
        runFilesStamp(audit, "2026-01-02T03:04:09.000Z"),
        new Blob([RESULT_CSV], { type: "text/csv" }),
      ),
    ).toMatchObject({ kind: "written" });
    const inFolder = async (fileName: string) =>
      (await folder.getFileHandle(fileName)).getFile();
    const stem = "alcove-record-2026-01-02T03-04-05-000Z";

    await mountVerifyScreen();
    await uploadAt(0, await inFolder(`${stem}.json`));
    await uploadAt(1, await inFolder(`${stem}.keys.json`));
    await clickSettled(
      page.getByRole("button", {
        name: "Re-supply your files to open the commitments",
      }),
    );
    await uploadAt(3, csvFile("input.csv", INPUT_CSV));
    await uploadAt(
      4,
      await inFolder("alcove-results-Riverbend-2026-01-02T03-04-05-000Z.csv"),
    );
    await clickSettled(
      page.getByRole("button", { name: "Verify with these files" }),
    );

    await expect.element(page.getByText("Verified")).toBeInTheDocument();
    await expect
      .element(page.getByText("Re-derives and matches"))
      .toBeInTheDocument();
  });

  test("the verdict's title takes the focus and is no live region, and a fault takes it whole", async () => {
    const { record, keys } = await buildFixture();
    await mountVerifyScreen();
    await uploadAt(0, jsonFile("rec.json", serializeExchangeRecord(record)));
    await uploadAt(
      1,
      jsonFile("rec.keys.json", serializeVerificationKeys(keys)),
    );
    await clickSettled(page.getByRole("button", { name: "Verify" }));

    await expect.element(page.getByText("Incomplete")).toHaveFocus();
    expect(document.activeElement?.textContent).toBe("Incomplete");
    const verdict = page.getByTestId("verdict").element();
    expect(document.activeElement?.closest("[aria-live]")).toBeNull();
    expect(
      verdict.querySelectorAll('[role="alert"], [role="status"]'),
    ).toHaveLength(0);
  });

  test("beside a signed verdict, the record's is spoken by the focus and the signed one by its region, once each", async () => {
    await verifyRecordAndSignedRecord();
    const verdicts = page.getByTestId("verdict").element();
    const recordTitle = verdicts.querySelector('[tabindex="-1"]');
    expect(recordTitle?.textContent).not.toContain("Signed receipt");
    await expect.poll(() => document.activeElement).toBe(recordTitle);
    expect(
      verdicts.querySelectorAll('[role="alert"], [role="status"]'),
    ).toHaveLength(0);
    const region = page.getByTestId("signed-verdict-announcement").element();
    await expect.poll(() => region.textContent).toBe("Signed receipt verified");
    const said = Array.from(
      document.querySelectorAll('[role="alert"], [role="status"]'),
    ).filter((live) => live.textContent.includes("Signed receipt"));
    expect(said).toEqual([region]);
  });

  test("a verdict is followed by no word that the page is ready to verify", async () => {
    const { record, keys } = await buildFixture();
    await mountVerifyScreen();
    const listening = listenForStatus();
    onTestFinished(() => listening.stop());
    const readySaid = () =>
      listening.heard().filter((text) => text === "Ready to verify.");
    await uploadAt(0, jsonFile("rec.json", serializeExchangeRecord(record)));
    await uploadAt(
      1,
      jsonFile("rec.keys.json", serializeVerificationKeys(keys)),
    );
    await expect.poll(readySaid).toHaveLength(1);
    await clickSettled(page.getByRole("button", { name: "Verify" }));
    await expect.element(page.getByText("Incomplete")).toHaveFocus();
    await new Promise((resolve) =>
      setTimeout(resolve, AFTER_FILE_NAMED_MS + 500),
    );
    expect(readySaid()).toHaveLength(1);
  });

  test.each([
    "Verify",
    "Verify with these files",
    "Verify with signed receipt",
  ])("%s keeps the focus while it works, until the verdict", async (label) => {
    await verifyRecordAndSignedRecord();
    await clickSettled(
      page.getByRole("button", {
        name: "Re-supply your files to open the commitments",
      }),
    );
    const release = holdDigests();
    await clickSettled(page.getByRole("button", { name: label, exact: true }));
    const working = page.getByRole("button", {
      name: `${label} (working)`,
      exact: true,
    });
    await expect.element(working).toHaveFocus();
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(document.activeElement).toBe(working.element());
    const spoken = listenForStatus();
    onTestFinished(() => spoken.stop());

    release();
    await expect
      .poll(() => document.activeElement?.closest('[data-testid="verdict"]'))
      .not.toBeNull();
    await expect
      .poll(() =>
        spoken.heard().filter((text) => text === "Signed receipt verified"),
      )
      .toHaveLength(1);
    await expect
      .element(page.getByRole("button", { name: label, exact: true }))
      .toBeEnabled();
  });

  test("a run that faults takes the earlier verdict off the page, and the next verdict takes the focus", async () => {
    const { record, keys } = await buildFixture();
    await mountVerifyScreen();
    await uploadAt(0, jsonFile("rec.json", serializeExchangeRecord(record)));
    await uploadAt(
      1,
      jsonFile("rec.keys.json", serializeVerificationKeys(keys)),
    );
    await clickSettled(
      page.getByRole("button", {
        name: "Re-supply your files to open the commitments",
      }),
    );
    await uploadAt(3, csvFile("input.csv", INPUT_CSV));
    await uploadAt(4, csvFile("result.csv", RESULT_CSV));
    const verify = page.getByRole("button", {
      name: "Verify with these files",
    });
    const focused = () => document.activeElement?.textContent;
    await clickSettled(verify);
    await expect.poll(focused).toBe("Verified");

    const read = vi.spyOn(Blob.prototype, "stream").mockImplementation(() => {
      throw new Error("the read failed");
    });
    onTestFinished(() => read.mockRestore());
    await clickSettled(verify);
    await expect.poll(focused).toContain("Verification could not run");
    expect(read).toHaveBeenCalled();
    expect(page.getByText("What was checked").elements()).toHaveLength(0);

    read.mockRestore();
    await clickSettled(verify);
    await expect.poll(focused).toBe("Verified");
    expect(
      page.getByText("Verification could not run").elements(),
    ).toHaveLength(0);
  });

  test.each([
    ["a real .xls", () => xlsFile("input.xls", OLE_BYTES)],
    ["a zip under a .csv name", () => csvFile("input.csv", "PK\u0003\u0004\n")],
  ])(
    "%s is refused by its first bytes, with no advice to re-save it",
    async (_what, refused) => {
      await verifyWithCsvs(refused(), csvFile("result.csv", RESULT_CSV));
      await expect
        .poll(() => document.activeElement?.textContent)
        .toContain(
          "Your input CSV or your result CSV is not a CSV file. Choose each " +
            "one exactly as the run used or wrote it.",
        );
      expect(document.body.textContent).not.toContain("Save As");
    },
  );

  test("text files named .xls are read", async () => {
    await verifyWithCsvs(
      xlsFile("input.xls", INPUT_CSV),
      xlsFile("result.xls", RESULT_CSV),
    );
    await expect
      .element(page.getByText("Opened and matches").first())
      .toBeInTheDocument();
  });

  test("a second run with the same inputs says the signed verdict again", async () => {
    await verifyRecordAndSignedRecord();
    const region = page.getByTestId("signed-verdict-announcement").element();
    await expect.poll(() => region.textContent).toBe("Signed receipt verified");
    const said: Array<string> = [];
    const observer = new MutationObserver(() => said.push(region.textContent));
    observer.observe(region, {
      childList: true,
      characterData: true,
      subtree: true,
    });
    onTestFinished(() => observer.disconnect());
    await clickSettled(
      page.getByRole("button", { name: "Verify with signed receipt" }),
    );
    await expect.poll(() => said).toEqual(["", "Signed receipt verified"]);
  });

  // clickSettled() waits on disclosurePanelMoving(), which reads the inline
  // styles Mantine's Collapse writes. If an upgrade changes them, the wait ends
  // early and nothing else fails; this does, because the panel is then not read
  // as moving.
  test("a disclosure panel reads as moving from its toggle's commit until it has opened", async () => {
    await mountVerifyScreen();
    expect(disclosurePanelMoving()).toBe(false);
    const toggle = page
      .getByRole("button", {
        name: "Re-supply your files to open the commitments",
      })
      .element();
    const collapse = document.getElementById(
      toggle.getAttribute("aria-controls") ?? "",
    )?.firstElementChild;

    // An observer runs after the toggle's commit and before the next frame,
    // which is where Mantine first writes its transition styles.
    let movingAtCommit: boolean | undefined;
    const commit = new MutationObserver(() => {
      movingAtCommit ??= disclosurePanelMoving();
    });
    commit.observe(toggle, { attributeFilter: ["aria-expanded"] });
    // Mantine displays the panel one frame before it sets the height the
    // transition runs to, so a frame always sees the panel both displayed and
    // moving, however few frames the transition gets.
    let sawDisplayedMoving = false;
    let frame = requestAnimationFrame(function sample() {
      if (collapse?.checkVisibility() === true && disclosurePanelMoving())
        sawDisplayedMoving = true;
      frame = requestAnimationFrame(sample);
    });
    onTestFinished(() => {
      commit.disconnect();
      cancelAnimationFrame(frame);
    });

    await userEvent.click(toggle);
    await expect
      .poll(disclosurePanelMoving, {
        message: "the opened panel never read as settled",
      })
      .toBe(false);
    expect(movingAtCommit).toBe(true);
    expect(sawDisplayedMoving).toBe(true);
    expect(collapse?.checkVisibility()).toBe(true);
  });

  test("under Detect the result file is read by the comma it was written with", async () => {
    const { record, keys } = await buildSemicolonFixture();
    await mountVerifyScreen();
    await uploadAt(0, jsonFile("semi.json", serializeExchangeRecord(record)));
    await uploadAt(
      1,
      jsonFile("semi.keys.json", serializeVerificationKeys(keys)),
    );
    await clickSettled(
      page.getByRole("button", {
        name: "Re-supply your files to open the commitments",
      }),
    );
    await uploadAt(3, csvFile("semi-input.csv", INPUT_CSV));
    await uploadAt(4, csvFile("semi-result.csv", SEMICOLON_RESULT_CSV));
    const delimiterSelect = page.getByRole("combobox", {
      name: "How your file separates fields",
    });
    await expect.element(delimiterSelect).toHaveValue(",");
    expect(
      delimiterSelect.getByRole("option", { name: /configuration/ }).query(),
    ).toBeNull();
    await userEvent.selectOptions(delimiterSelect, "detect");

    await clickSettled(
      page.getByRole("button", { name: "Verify with these files" }),
    );
    await expect
      .element(page.getByText("Opened and matches").first())
      .toBeInTheDocument();
    expect(page.getByText("Verification failed").query()).toBeNull();
  });

  test("a record file chosen after another keeps its place when the earlier read settles last", async () => {
    const first = await buildFixture("Zmlyc3Q");
    const second = await buildFixture();
    // The first file's read is held open until the second has landed.
    const releaseFirstRead = holdReads("first-record.json");
    await mountVerifyScreen();

    const recordInput = document.querySelectorAll('input[type="file"]')[0];
    await userEvent.upload(
      page.elementLocator(recordInput),
      jsonFile("first-record.json", serializeExchangeRecord(first.record)),
    );
    await uploadAt(
      0,
      jsonFile("second-record.json", serializeExchangeRecord(second.record)),
    );
    releaseFirstRead();
    await flushPendingUpdates();
    await flushPendingUpdates();

    expect(app.container.textContent).toContain("second-record.json");
    expect(app.container.textContent).not.toContain("first-record.json");
  });

  test("a record read after a later choice was refused is named as chosen before that, beside the refusal", async () => {
    expectConsole("warn", 'rejected 1 file(s): ["file-invalid-type"]');
    const { record } = await buildFixture();
    const releaseRead = holdReads("record.json");
    await mountVerifyScreen();
    const listening = listenForStatus();
    onTestFinished(() => listening.stop());
    const input = page.elementLocator(
      document.querySelectorAll('input[type="file"]')[0],
    );
    await userEvent.upload(
      input,
      jsonFile("record.json", serializeExchangeRecord(record)),
    );
    // The refused file has the same name, so the name alone would mislead.
    await userEvent.upload(
      input,
      new File(["x"], "record.json", { type: "image/png" }),
    );
    // The status region holds the refusal too once it is spoken.
    const refusalsShown = () =>
      page
        .getByText(/^That file is not a JSON file/)
        .elements()
        .filter((element) => element.closest('[role="status"]') === null)
        .map((element) => element.textContent);
    await expect.poll(refusalsShown).toHaveLength(1);
    const [refused] = refusalsShown();
    const heard = () =>
      listening.heard().filter((text) => text.includes("That file is"));
    await expect.poll(heard).toEqual([refused]);

    releaseRead();
    await expect
      .poll(heard)
      .toEqual([refused, `${refused} You chose record.json before that.`]);
    expect(refusalsShown()).toEqual([refused]);
    await expect
      .element(page.getByText("record.json", { exact: true }))
      .toBeVisible();
    expect(
      listening.heard().filter((text) => text.startsWith("You chose")),
    ).toEqual([]);
  });

  test("a tampered record renders the accurate altered-or-wrong-file failed state", async () => {
    const { record, keys } = await buildFixture();
    const original = record.commitments.localPayloadSent;
    const altered = (original[0] === "A" ? "B" : "A") + original.slice(1);
    const tampered: ExchangeRecord = {
      ...record,
      commitments: {
        ...record.commitments,
        localPayloadSent: altered,
      },
    };
    await mountVerifyScreen();

    await uploadAt(0, jsonFile("rec.json", serializeExchangeRecord(tampered)));
    await uploadAt(
      1,
      jsonFile("rec.keys.json", serializeVerificationKeys(keys)),
    );
    // Open re-supply, load the input and result so the commitment is opened and
    // the mismatch is reached.
    await clickSettled(
      page.getByRole("button", {
        name: "Re-supply your files to open the commitments",
      }),
    );
    await uploadAt(3, csvFile("input.csv", INPUT_CSV));
    await uploadAt(4, csvFile("result.csv", RESULT_CSV));
    await clickSettled(
      page.getByRole("button", { name: "Verify with these files" }),
    );

    await expect
      .element(page.getByText("Verification failed"))
      .toBeInTheDocument();
    await expect
      .element(
        page.getByText("the exchange record was altered", { exact: false }),
      )
      .toBeInTheDocument();
    await expect
      .element(page.getByText("is not from this exchange", { exact: false }))
      .toBeInTheDocument();
  });

  test("a record whose partner's name was changed fails, and the row names it", async () => {
    const { record, keys } = await buildFixture();
    await mountVerifyScreen();
    await uploadAt(
      0,
      jsonFile(
        "rec.json",
        serializeExchangeRecord({ ...record, partnerIdentity: "Party C" }),
      ),
    );
    await uploadAt(
      1,
      jsonFile("rec.keys.json", serializeVerificationKeys(keys)),
    );
    await clickSettled(
      page.getByRole("button", { name: "Verify", exact: true }),
    );
    await expect
      .element(page.getByText("Verification failed"))
      .toBeInTheDocument();
    await expect
      .element(page.getByText("The partner's name: Does not match"))
      .toBeInTheDocument();
    await expect
      .element(
        page.getByText('The record says "Party C"; its terms say "Party B".'),
      )
      .toBeInTheDocument();
  });

  test("a received null the result wrote as an empty cell is named beside the mismatch", async () => {
    // The partner's second value was null when it was committed; the result file
    // writes a null and an empty string the same way, so the re-supply reproduces
    // an empty string and the received-payload commitment cannot open. The reader
    // gets the reason rather than a bare mismatch that is treated as tampering.
    const { record, keys } = await buildExchangeRecord({
      localTerms: LOCAL_TERMS,
      partnerTerms: PARTNER_TERMS,
      contributedLinkageFields: ["ssn"],
      outcome: "completed",
      certificateMismatchObserved: false,
      recordsExposed: 2,
      localPayloadSent,
      partnerPayloadReceived: {
        columns: ["clinic"],
        rows: [["north"], [null]],
      },
      associationTable,
      createdAt: "2026-01-02T03:04:05.000Z",
      receiptBinder: RECEIPT_BINDER,
    });
    await mountVerifyScreen();

    await uploadAt(0, jsonFile("rec.json", serializeExchangeRecord(record)));
    await uploadAt(
      1,
      jsonFile("rec.keys.json", serializeVerificationKeys(keys)),
    );
    await clickSettled(
      page.getByRole("button", {
        name: "Re-supply your files to open the commitments",
      }),
    );
    await uploadAt(3, csvFile("input.csv", INPUT_CSV));
    await uploadAt(
      4,
      // Our row 0 pairs the partner's row 1 -- the null cell -- so the result
      // holds it as an empty cell.
      csvFile("result.csv", "pid,partner_row,clinic\nP0,1,\nP1,0,north\n"),
    );
    await clickSettled(
      page.getByRole("button", { name: "Verify with these files" }),
    );

    await expect
      .element(page.getByText("Verification failed"))
      .toBeInTheDocument();
    await expect
      .element(page.getByText("has empty cells", { exact: false }).first())
      .toBeInTheDocument();
    await expect
      .element(
        page
          .getByText("a committed empty string from a committed null", {
            exact: false,
          })
          .first(),
      )
      .toBeInTheDocument();
  });

  test("a mismatch with no empty cells earns no note", async () => {
    // The tampered-record test above reaches a mismatch through an altered
    // commitment; this one reaches the same partnerPayloadReceived mismatch
    // through a re-supply that simply differs from what was committed
    // -- no cell involved is ever empty, so the null explanation is impossible
    // and must not appear beside it.
    const { record, keys } = await buildFixture();
    await mountVerifyScreen();

    await uploadAt(0, jsonFile("rec.json", serializeExchangeRecord(record)));
    await uploadAt(
      1,
      jsonFile("rec.keys.json", serializeVerificationKeys(keys)),
    );
    await clickSettled(
      page.getByRole("button", {
        name: "Re-supply your files to open the commitments",
      }),
    );
    await uploadAt(3, csvFile("input.csv", INPUT_CSV));
    await uploadAt(
      4,
      // Our row 0 pairs the partner's row 1, whose committed value was "south";
      // re-supplying a different non-empty value mismatches without an empty
      // cell anywhere in the re-supplied payload.
      csvFile("result.csv", "pid,partner_row,clinic\nP0,1,east\nP1,0,north\n"),
    );
    await clickSettled(
      page.getByRole("button", { name: "Verify with these files" }),
    );

    await expect
      .element(page.getByText("Verification failed"))
      .toBeInTheDocument();
    // The absence below means nothing unless the mismatch the note would sit
    // beside is the one it explains: a run failing somewhere else entirely would
    // have no note either.
    await expect
      .element(page.getByText("The payload you received: Does not match"))
      .toBeInTheDocument();
    await expect
      .element(
        page.getByText("a committed empty string from a committed null", {
          exact: false,
        }),
      )
      .not.toBeInTheDocument();
  });

  test("a missing-salt keys file renders the distinct wrong-or-drifted state", async () => {
    const { record, keys } = await buildFixture();
    // The optional association-table salt is schema-valid to omit, so the keys
    // file parses (the mandatory salts stay), reaching the unopenable path.
    const wrongKeys: VerificationKeys = {
      ...keys,
      salts: { ...keys.salts, associationTable: undefined },
    };
    await mountVerifyScreen();

    await uploadAt(0, jsonFile("rec.json", serializeExchangeRecord(record)));
    await uploadAt(
      1,
      jsonFile("rec.keys.json", serializeVerificationKeys(wrongKeys)),
    );
    await clickSettled(page.getByRole("button", { name: "Verify" }));

    await expect.element(page.getByText("Incomplete")).toBeInTheDocument();
    await expect
      .element(page.getByText("Cannot be opened").first())
      .toBeInTheDocument();
    await expect
      .element(
        page.getByText("the keys file is not this record's", { exact: false }),
      )
      .toBeInTheDocument();
  });

  test("a malformed record shows a designed alert without clearing the input", async () => {
    const { record, keys } = await buildFixture();
    await mountVerifyScreen();

    // Load valid keys first, then a malformed record.
    await uploadAt(
      1,
      jsonFile("rec.keys.json", serializeVerificationKeys(keys)),
    );
    await uploadAt(0, jsonFile("rec.json", "{ not json"));

    await expect
      .element(page.getByText("This record could not be used", { exact: true }))
      .toBeInTheDocument();
    // The chosen file card stays: the input was not cleared.
    await expect
      .element(page.getByText("rec.json", { exact: true }))
      .toBeInTheDocument();
    // Verify is gated: no valid record, so no verdict.
    await expect
      .element(page.getByRole("button", { name: "Verify" }))
      .toBeDisabled();
    // A good record clears the alert and re-enables Verify. Its name differs
    // from the malformed file's so that the card this upload commits is a
    // signal of its own (see uploadFile).
    await uploadAt(
      0,
      jsonFile("rec-fixed.json", serializeExchangeRecord(record)),
    );
    await expect
      .element(page.getByRole("button", { name: "Verify" }))
      .toBeEnabled();
  });

  test("a refused record is spoken after its name, once for each file, and the focus stays on the file button", async () => {
    await mountVerifyScreen();
    const button = document.querySelector<HTMLInputElement>(
      'input[type="file"][aria-label="Exchange record"]',
    );
    button?.focus();
    const listening = listenForStatus();
    onTestFinished(() => listening.stop());
    const refused = (name: string) =>
      expect.stringMatching(
        new RegExp(
          `^You chose ${name}\\.json\\. This record could not be used\\. .+`,
        ),
      );
    await uploadAt(0, jsonFile("first.json", "{ not json"));
    await expect.poll(() => listening.heard()).toEqual([refused("first")]);
    await uploadAt(0, jsonFile("second.json", "{ not json"));
    await expect
      .poll(() => listening.heard())
      .toEqual([refused("first"), refused("second")]);
    expect(document.activeElement).toBe(button);
    // The box holds the same words, so it is no live region of its own.
    expect(page.getByRole("alert").query()).toBeNull();
  });

  // A rejected read is named in the slot's alert, not left unhandled.
  test.each([
    { label: "Exchange record", title: "This record could not be used" },
    { label: "Verification keys", title: "These keys could not be used" },
    { label: "Signed receipt", title: "This signed receipt could not be used" },
  ])(
    "an unreadable file in the $label slot is named, with the remedy",
    async ({ label, title }) => {
      const unreadableName = "unreadable.json";
      const realText = Blob.prototype.text;
      const textSpy = vi
        .spyOn(Blob.prototype, "text")
        .mockImplementation(function (this: Blob) {
          return this instanceof File && this.name === unreadableName
            ? Promise.reject(new DOMException("gone", "NotReadableError"))
            : realText.call(this);
        });
      onTestFinished(() => {
        textSpy.mockRestore();
      });
      await mountVerifyScreen();
      if (label !== "Exchange record" && label !== "Verification keys")
        await clickSettled(
          page.getByRole("button", {
            name: "Check the partner's signatures with the signed receipt",
          }),
        );

      const listening = listenForStatus();
      onTestFinished(() => listening.stop());
      await uploadTo(label, jsonFile(unreadableName, "{}"));

      const message = `Could not read the file "${unreadableName}". Check that it still exists and that you can open it, then choose it again.`;
      await expect
        .element(page.getByText(title, { exact: true }))
        .toBeVisible();
      await expect
        .element(page.getByText(message, { exact: true }))
        .toBeVisible();
      await expect
        .poll(() => listening.heard())
        .toEqual([`You chose ${unreadableName}. ${title}. ${message}`]);
      await expect
        .element(page.getByRole("button", { name: "Verify", exact: true }))
        .toBeDisabled();
    },
  );

  test("re-supplying only one of the input/result CSVs disables the top Verify button and warns", async () => {
    const { record, keys } = await buildFixture();
    await mountVerifyScreen();

    await uploadAt(0, jsonFile("rec.json", serializeExchangeRecord(record)));
    await uploadAt(
      1,
      jsonFile("rec.keys.json", serializeVerificationKeys(keys)),
    );
    await expect
      .element(page.getByRole("button", { name: "Verify" }))
      .toBeEnabled();

    await clickSettled(
      page.getByRole("button", {
        name: "Re-supply your files to open the commitments",
      }),
    );
    await uploadAt(3, csvFile("input.csv", INPUT_CSV));

    // One of the two re-supply files is present: the top-level Verify button
    // must not silently ignore it, and the warning must be visible outside the
    // (still-open) re-supply section too. Both Verify buttons are on screen
    // now, so disambiguate from "Verify with these files" by exact name.
    await expect
      .element(page.getByRole("button", { name: "Verify", exact: true }))
      .toBeDisabled();
    await expect
      .element(
        page
          .getByText(
            "Supply both the input and the result to open the commitments",
            { exact: false },
          )
          .first(),
      )
      .toBeInTheDocument();

    // Supplying the second CSV clears the warning and re-enables the button.
    await uploadAt(4, csvFile("result.csv", RESULT_CSV));
    await expect
      .element(page.getByRole("button", { name: "Verify", exact: true }))
      .toBeEnabled();
    await expect
      .element(
        page.getByText(
          "Supply both the input and the result to open the commitments",
          { exact: false },
        ),
      )
      .not.toBeInTheDocument();
  });

  test("the one-CSV notice is announced once, by one always-mounted polite region", async () => {
    const { record, keys } = await buildFixture();
    await mountVerifyScreen();
    const sentence =
      "Supply both the input and the result to open the commitments, or neither.";
    const announcement = page.getByTestId("one-csv-announcement");
    const withRole = (): Array<Element> =>
      [...document.querySelectorAll('[role="status"], [aria-live]')].filter(
        (el) => el.textContent.includes(sentence),
      );

    await expect.element(announcement).toBeInTheDocument();
    await expect.element(announcement).toHaveAttribute("role", "status");
    await expect.element(announcement).toHaveAttribute("aria-live", "polite");
    await expect.element(announcement).toBeEmptyDOMElement();

    await uploadAt(0, jsonFile("rec.json", serializeExchangeRecord(record)));
    await uploadAt(
      1,
      jsonFile("rec.keys.json", serializeVerificationKeys(keys)),
    );
    await clickSettled(
      page.getByRole("button", {
        name: "Re-supply your files to open the commitments",
      }),
    );
    await uploadAt(3, csvFile("input.csv", INPUT_CSV));

    await expect.element(announcement).toHaveTextContent(sentence);
    // Both visible notices show the sentence; only the one region announces it.
    expect(
      document.querySelectorAll("[data-testid='one-csv-announcement']"),
    ).toHaveLength(1);
    expect(withRole()).toHaveLength(1);

    await uploadAt(4, csvFile("result.csv", RESULT_CSV));
    await expect.element(announcement).toBeEmptyDOMElement();
  });

  test("loading another agreed-terms file after a verdict clears it, and the next run reads that file", async () => {
    const { record, keys } = await buildFixture();
    await mountVerifyScreen();

    await uploadAt(0, versionOneFile("rec.json", record));
    await uploadAt(
      1,
      jsonFile("rec.keys.json", serializeVerificationKeys(keys)),
    );
    await clickSettled(
      page.getByRole("button", {
        name: "Re-supply your files to open the commitments",
      }),
    );
    await uploadAt(3, csvFile("input.csv", INPUT_CSV));
    await uploadAt(4, csvFile("result.csv", RESULT_CSV));
    await uploadTo("Agreed terms", agreedTermsFile("rec.terms.json"));
    await clickSettled(
      page.getByRole("button", { name: "Verify with these files" }),
    );
    await expect.element(page.getByText("Verified")).toBeInTheDocument();
    await expect
      .element(page.getByText("Re-derives and matches"))
      .toBeInTheDocument();

    // Another file changes what a re-run would consume, so the stale verdict
    // (still claiming "Re-derives and matches") must not be left on screen: it
    // must disappear until Verify runs again.
    await uploadTo(
      "Agreed terms",
      agreedTermsFile("other.terms.json", {
        ...PARTNER_TERMS,
        identity: "Party C",
      }),
    );
    await expect.element(page.getByText("Verified")).not.toBeInTheDocument();
    await expect
      .element(page.getByText("Re-derives and matches"))
      .not.toBeInTheDocument();

    await clickSettled(
      page.getByRole("button", { name: "Verify with these files" }),
    );
    await expect
      .element(page.getByText("Verification failed"))
      .toBeInTheDocument();
    await expect.element(page.getByText("Does not match")).toBeInTheDocument();
  });

  test("a version 1 record is not verified without its agreed-terms file", async () => {
    const { record, keys } = await buildFixture();
    await mountVerifyScreen();
    await uploadAt(0, versionOneFile("rec.json", record));
    await uploadAt(
      1,
      jsonFile("rec.keys.json", serializeVerificationKeys(keys)),
    );
    await clickSettled(
      page.getByRole("button", {
        name: "Re-supply your files to open the commitments",
      }),
    );
    await uploadAt(3, csvFile("input.csv", INPUT_CSV));
    await uploadAt(4, csvFile("result.csv", RESULT_CSV));
    await clickSettled(
      page.getByRole("button", { name: "Verify with these files" }),
    );
    await expect.element(page.getByText("Incomplete")).toBeInTheDocument();
    await expect
      .element(
        page.getByText("Load the agreed-terms file from this exchange", {
          exact: false,
        }),
      )
      .toBeInTheDocument();
  });

  test("an agreed-terms file beside a record that holds the terms is not used, and the page says so", async () => {
    const { record, keys } = await buildFixture();
    await mountVerifyScreen();
    await uploadAt(0, jsonFile("rec.json", serializeExchangeRecord(record)));
    await uploadAt(
      1,
      jsonFile("rec.keys.json", serializeVerificationKeys(keys)),
    );
    const listening = listenForStatus();
    onTestFinished(() => listening.stop());
    await uploadTo(
      "Agreed terms",
      agreedTermsFile("other.terms.json", {
        ...PARTNER_TERMS,
        identity: "Party C",
      }),
    );
    const unused =
      "This file is not used: the exchange record you loaded holds the " +
      "agreed terms itself, and they are checked from there.";
    await expect.element(page.getByText(unused)).toBeInTheDocument();
    await expect
      .poll(() => listening.heard())
      .toContain(`You chose other.terms.json. ${unused}`);
    await clickSettled(page.getByRole("button", { name: "Verify" }));
    await expect
      .element(page.getByText("Re-derives and matches"))
      .toBeInTheDocument();
  });

  test("an agreed-terms file beside a record with terms this version cannot read is not said to be checked from there", async () => {
    const { record } = await buildFixture();
    const raw = JSON.parse(serializeExchangeRecord(record)) as {
      agreedTerms: { partnerTerms: Record<string, unknown> };
    };
    raw.agreedTerms.partnerTerms.laterMember = "x";
    await mountVerifyScreen();
    await uploadAt(0, jsonFile("rec.json", JSON.stringify(raw)));
    const listening = listenForStatus();
    onTestFinished(() => listening.stop());
    await uploadTo("Agreed terms", agreedTermsFile("x.terms.json"));
    const unused =
      "This file is not used: such a file is used only with an exchange " +
      "record that holds no terms, and the one you loaded holds terms this " +
      "version cannot read.";
    await expect.element(page.getByText(unused)).toBeInTheDocument();
    await expect
      .poll(() => listening.heard())
      .toContain(`You chose x.terms.json. ${unused}`);
  });

  test("a record whose terms were changed fails", async () => {
    const { record, keys } = await buildFixture();
    if (record.agreedTerms === undefined)
      throw new Error("the record holds no agreed terms");
    await mountVerifyScreen();
    await uploadAt(
      0,
      jsonFile(
        "rec.json",
        JSON.stringify({
          ...record,
          agreedTerms: {
            ...record.agreedTerms,
            partnerTerms: { ...PARTNER_TERMS, date: "2025-02-02" },
          },
        }),
      ),
    );
    await uploadAt(
      1,
      jsonFile("rec.keys.json", serializeVerificationKeys(keys)),
    );
    await clickSettled(page.getByRole("button", { name: "Verify" }));
    await expect
      .element(page.getByText("Verification failed"))
      .toBeInTheDocument();
  });

  test("loading a new record file clears the previous exchange's files", async () => {
    const { record, keys } = await buildFixture();
    await mountVerifyScreen();

    await uploadAt(0, jsonFile("rec.json", serializeExchangeRecord(record)));
    await uploadAt(
      1,
      jsonFile("rec.keys.json", serializeVerificationKeys(keys)),
    );
    await clickSettled(
      page.getByRole("button", {
        name: "Re-supply your files to open the commitments",
      }),
    );
    await uploadAt(3, csvFile("input.csv", INPUT_CSV));
    await uploadAt(4, csvFile("result.csv", RESULT_CSV));
    await uploadTo("Agreed terms", agreedTermsFile("rec.terms.json"));
    const termsInput = () =>
      document.querySelector('input[type="file"][aria-label^="Agreed terms"]');
    const inputHoldingTheTerms = termsInput();

    // Swap in a different (still valid) record: the stale files from the
    // previous exchange must not silently feed the next verify.
    const listening = listenForStatus();
    onTestFinished(() => listening.stop());
    await uploadAt(0, jsonFile("rec2.json", serializeExchangeRecord(record)));
    await expect
      .poll(() => listening.heard())
      .toContain(
        "You chose rec2.json. Other files on this page were cleared: Agreed terms, Your input CSV, and Your result CSV. Choose them again if you need them.",
      );
    expect(termsInput()).not.toBeNull();
    expect(termsInput()).not.toBe(inputHoldingTheTerms);
    expect(termsInput()?.getAttribute("aria-label")).toBe("Agreed terms");
    await expect
      .element(page.getByText("input.csv", { exact: true }))
      .not.toBeInTheDocument();
    await expect
      .element(page.getByText("result.csv", { exact: true }))
      .not.toBeInTheDocument();
    await expect
      .element(page.getByText("rec.terms.json", { exact: true }))
      .not.toBeInTheDocument();
  });

  test("the notice of cleared files leaves the region once one of them is chosen again", async () => {
    const { record } = await buildFixture();
    const said = await loadRecordOverAgreedTerms(record);
    const recordRegion = () =>
      fileCardRegion(
        document.querySelectorAll('input[type="file"]')[0],
      ).querySelector('[role="status"]')?.textContent;
    expect(recordRegion()).toContain(CLEARED_AGREED_TERMS);

    await uploadTo("Agreed terms", agreedTermsFile("x.terms.json"));
    await expect.poll(recordRegion).toBe("");
    await expect.poll(() => said().length).toBe(3);
    await pastTheDialogWait();
    // The record holds the terms, so the file chosen again is said to be unused.
    expect(said().slice(2)).toEqual([
      "You chose x.terms.json. This file is not used: the exchange record you " +
        "loaded holds the agreed terms itself, and they are checked from there.",
    ]);
    expect(recordRegion()).toBe("");
  });

  test("a second record of the same name says nothing until it is read, and no earlier notice", async () => {
    const { record } = await buildFixture();
    const said = await loadRecordOverAgreedTerms(record);

    const releaseRead = holdReads("rec.json");
    await chooseRecordAgain(record);
    await pastTheDialogWait();
    expect(said().slice(2)).toEqual([]);

    releaseRead();
    await expect.poll(() => said().slice(2)).toEqual(["You chose rec.json."]);
  });

  test("a slow second record that clears files says which once it is read", async () => {
    const { record } = await buildFixture();
    await mountVerifyScreen();
    const listening = listenForStatus();
    onTestFinished(() => listening.stop());
    const said = () => listening.heard();
    await uploadAt(0, jsonFile("rec.json", serializeExchangeRecord(record)));
    await expect.poll(() => said().length).toBe(1);
    await uploadTo("Agreed terms", agreedTermsFile("x.terms.json"));
    await expect.poll(() => said().length).toBe(2);

    const releaseRead = holdReads("rec.json");
    await chooseRecordAgain(record);
    await pastTheDialogWait();
    expect(said().slice(2)).toEqual([]);

    releaseRead();
    await expect
      .poll(() => said().slice(2))
      .toEqual([`You chose rec.json. ${CLEARED_AGREED_TERMS}`]);
  });

  test("a signed receipt with both certificates anchored reaches the signed verified verdict", async () => {
    const { record, keys } = await buildFixture();
    const { signed, ourFingerprint, partnerFingerprint } =
      await buildSignedFixture(record);
    await mountVerifyScreen();

    // The exchange record states who this exchange was between and what terms
    // it agreed on, which the signature checks are held against.
    await uploadAt(0, jsonFile("rec.json", serializeExchangeRecord(record)));
    await uploadAt(
      1,
      jsonFile("rec.keys.json", serializeVerificationKeys(keys)),
    );
    await clickSettled(
      page.getByRole("button", {
        name: "Check the partner's signatures with the signed receipt",
      }),
    );
    await uploadTo(
      "Signed receipt",
      jsonFile("alcove-receipt-x.json", serializeDualSignedRecord(signed)),
    );
    await userEvent.fill(
      page.getByLabelText(PARTNER_FINGERPRINT_LABEL),
      partnerFingerprint,
    );
    await userEvent.fill(
      page.getByLabelText(OWN_FINGERPRINT_LABEL),
      ourFingerprint,
    );
    await clickSettled(
      page.getByRole("button", { name: "Verify with signed receipt" }),
    );

    await expect
      .element(page.getByTestId("verdict").getByText("Signed receipt verified"))
      .toBeInTheDocument();
    await expect
      .element(
        page.getByText("Matches the value under Your partner's fingerprint"),
      )
      .toBeInTheDocument();
    await expect
      .element(page.getByText("Matches the value under Your fingerprint"))
      .toBeInTheDocument();
    // The record's own section stops claiming signatures went unchecked when a
    // signed-receipt verdict is on screen beside it.
    await expect
      .element(
        page
          .getByText("are checked below, against the signed receipt", {
            exact: false,
          })
          .first(),
      )
      .toBeInTheDocument();
  });

  /** Makes a signing key in this browser, deleted with the test. */
  async function makeBrowserKey(name: string): Promise<string> {
    const made = await createSigningIdentity(name);
    made.file.discard();
    onTestFinished(() => deleteSigningIdentity(made.identity.fingerprint));
    return made.identity.fingerprint;
  }

  /** The page with a record, its keys, and a receipt the browser key
   * `signedWith` signed, and the partner's fingerprint entered. */
  async function loadReceiptSignedInThisBrowser(
    signedWith: string,
  ): Promise<void> {
    const { record, keys } = await buildFixture();
    const signer = (await getSigningIdentity(signedWith))?.handle;
    if (signer === undefined) throw new Error("the identity was not stored");
    expect(signer.privateKey.extractable).toBe(false);
    const partner = await generateSigningIdentity(PARTNER_IDENTITY);
    const content: ReceiptContent = {
      termsHash: record.termsHash,
      initiatorToResponderPayload: "aTJyUGF5bG9hZA",
      responderToInitiatorPayload: "cjJpUGF5bG9hZA",
      binder: RECEIPT_BINDER,
    };
    const signed: DualSignedRecord = {
      version: SIGNED_RECEIPT_V2_VERSION,
      content,
      initiator: await signReceiptBlock(signer, content, "initiator"),
      responder: await signReceiptBlock(
        await signingKeyHandleFromIdentity(partner),
        content,
        "responder",
      ),
    };
    await mountVerifyScreen();
    await uploadAt(0, jsonFile("rec.json", serializeExchangeRecord(record)));
    await uploadAt(
      1,
      jsonFile("rec.keys.json", serializeVerificationKeys(keys)),
    );
    await openSignedSection();
    await uploadTo(
      "Signed receipt",
      jsonFile("alcove-receipt-x.json", serializeDualSignedRecord(signed)),
    );
    await userEvent.fill(
      page.getByLabelText(PARTNER_FINGERPRINT_LABEL),
      await computeCertificateFingerprint(partner.certificate),
    );
  }

  async function openSignedSection(): Promise<void> {
    await clickSettled(
      page.getByRole("button", {
        name: "Check the partner's signatures with the signed receipt",
      }),
    );
  }

  const verifySigned = () =>
    clickSettled(
      page.getByRole("button", { name: "Verify with signed receipt" }),
    );

  test("the one signing key this browser holds fills in your fingerprint before any receipt is loaded", async () => {
    const held = await makeBrowserKey(LOCAL_IDENTITY);
    await mountVerifyScreen();
    await openSignedSection();

    await expect
      .element(page.getByLabelText(OWN_FINGERPRINT_LABEL))
      .toHaveValue(held);
    await expect
      .element(
        page.getByText(`This is the fingerprint of ${LOCAL_IDENTITY}`, {
          exact: false,
        }),
      )
      .toBeInTheDocument();
    await expect
      .element(page.getByLabelText(PARTNER_FINGERPRINT_LABEL))
      .toHaveValue("");
  });

  test("a receipt the held key signed verifies with your side filled in", async () => {
    await loadReceiptSignedInThisBrowser(await makeBrowserKey(LOCAL_IDENTITY));
    await verifySigned();

    await expect
      .element(page.getByTestId("verdict").getByText("Signed receipt verified"))
      .toBeInTheDocument();
    await expect
      .element(page.getByText("Matches the value under Your fingerprint"))
      .toBeInTheDocument();
  });

  test("a held key that did not sign the receipt is filled in and fails, never replaced by the receipt's own", async () => {
    const { record } = await buildFixture();
    const { signed, partnerFingerprint } = await buildSignedFixture(record);
    const held = await makeBrowserKey("Party C");
    await mountVerifyScreen();
    await openSignedSection();
    await uploadTo(
      "Signed receipt",
      jsonFile("alcove-receipt-x.json", serializeDualSignedRecord(signed)),
    );
    await userEvent.fill(
      page.getByLabelText(PARTNER_FINGERPRINT_LABEL),
      partnerFingerprint,
    );
    await expect
      .element(page.getByLabelText(OWN_FINGERPRINT_LABEL))
      .toHaveValue(held);
    await verifySigned();

    await expect
      .element(
        page
          .getByTestId("verdict")
          .getByText("Signed receipt verification failed"),
      )
      .toBeInTheDocument();
    await expect
      .element(
        page.getByText(
          "The value under Your fingerprint matches neither certificate",
          { exact: false },
        ),
      )
      .toBeInTheDocument();
    expect(
      page.getByTestId("verdict").getByText("Signed receipt verified").query(),
    ).toBeNull();
  });

  test("with several held keys the operator chooses which one fills in your fingerprint", async () => {
    const signedWith = await makeBrowserKey(LOCAL_IDENTITY);
    const other = await makeBrowserKey("Party C");
    await loadReceiptSignedInThisBrowser(signedWith);
    const choice = page.getByLabelText("Signing key in this browser");
    const ownBox = page.getByLabelText(OWN_FINGERPRINT_LABEL);
    await expect.element(choice).toHaveValue("");
    await expect.element(ownBox).toHaveValue("");

    await userEvent.selectOptions(choice, other);
    await verifySigned();
    await expect
      .element(
        page
          .getByTestId("verdict")
          .getByText("Signed receipt verification failed"),
      )
      .toBeInTheDocument();

    await userEvent.selectOptions(choice, signedWith);
    await expect.element(ownBox).toHaveValue(signedWith);
    await verifySigned();
    await expect
      .element(page.getByTestId("verdict").getByText("Signed receipt verified"))
      .toBeInTheDocument();
  });

  test("two held keys of one name are both offered, and neither is filled in", async () => {
    const held = [
      await makeBrowserKey(LOCAL_IDENTITY),
      await makeBrowserKey(LOCAL_IDENTITY),
    ];
    await mountVerifyScreen();
    await openSignedSection();

    const choice = page.getByLabelText("Signing key in this browser");
    await expect.element(choice).toHaveValue("");
    await expect
      .element(page.getByLabelText(OWN_FINGERPRINT_LABEL))
      .toHaveValue("");
    const options = Array.from(
      (choice.element() as HTMLSelectElement).options,
      ({ value, text }) => [value, text],
    );
    expect(options).toHaveLength(3);
    expect(options).toEqual(
      expect.arrayContaining([
        ["", "None"],
        ...held.map((key) => [
          key,
          `${LOCAL_IDENTITY} (${fingerprintStart(key)})`,
        ]),
      ]),
    );
  });

  test("an auditor verifies a receipt and its record with the two fingerprints alone", async () => {
    const { record } = await buildFixture();
    const { signed, ourFingerprint, partnerFingerprint } =
      await buildSignedFixture(record);
    await mountVerifyScreen();
    await uploadAt(0, jsonFile("rec.json", serializeExchangeRecord(record)));
    await openSignedSection();
    await uploadTo(
      "Signed receipt",
      jsonFile("alcove-receipt-x.json", serializeDualSignedRecord(signed)),
    );
    await expect
      .element(page.getByText(FINGERPRINT_SOURCE_NOTE))
      .toBeInTheDocument();
    await userEvent.fill(
      page.getByLabelText(OWN_FINGERPRINT_LABEL),
      ourFingerprint,
    );
    await verifySigned();
    await expect
      .element(
        page.getByTestId("verdict").getByText("Signed receipt incomplete"),
      )
      .toBeInTheDocument();

    await userEvent.fill(
      page.getByLabelText(PARTNER_FINGERPRINT_LABEL),
      partnerFingerprint,
    );
    await verifySigned();
    await expect
      .element(page.getByTestId("verdict").getByText("Signed receipt verified"))
      .toBeInTheDocument();
  });

  // A run whose receipt holds the partner's terms: its version 1 record, its
  // keys, the agreed-terms file, and the receipt with both certificates anchored.
  async function verifyWithTermsInTheReceipt(termsFile: File): Promise<void> {
    const { record, keys } = await buildFixture();
    const { signed, ourFingerprint, partnerFingerprint } =
      await buildSignedFixture(record, PARTNER_TERMS);
    await mountVerifyScreen();

    await uploadAt(0, versionOneFile("rec.json", record));
    await uploadAt(
      1,
      jsonFile("rec.keys.json", serializeVerificationKeys(keys)),
    );
    await uploadTo("Agreed terms", termsFile);
    await clickSettled(
      page.getByRole("button", {
        name: "Check the partner's signatures with the signed receipt",
      }),
    );
    await uploadTo(
      "Signed receipt",
      jsonFile("alcove-receipt-x.json", serializeDualSignedRecord(signed)),
    );
    await userEvent.fill(
      page.getByLabelText(PARTNER_FINGERPRINT_LABEL),
      partnerFingerprint,
    );
    await userEvent.fill(
      page.getByLabelText(OWN_FINGERPRINT_LABEL),
      ourFingerprint,
    );
    await clickSettled(
      page.getByRole("button", { name: "Verify with signed receipt" }),
    );
  }

  test("an agreed-terms file matching the receipt's copy checks the agreed-terms hash", async () => {
    await verifyWithTermsInTheReceipt(agreedTermsFile("rec.terms.json"));

    await expect
      .element(page.getByText("Re-derives and matches"))
      .toBeInTheDocument();
    await expect
      .element(page.getByTestId("verdict").getByText("Signed receipt verified"))
      .toBeInTheDocument();
  });

  test("an agreed-terms file whose copy of the partner's terms differs from the receipt's fails", async () => {
    await verifyWithTermsInTheReceipt(
      agreedTermsFile("rec.terms.json", {
        ...PARTNER_TERMS,
        date: "2025-02-02",
      }),
    );

    await expect
      .element(page.getByText("Verification failed"))
      .toBeInTheDocument();
    await expect
      .element(
        page.getByText(
          "Its copy of one party's terms differs from the copy in the " +
            "signed receipt.",
        ),
      )
      .toBeInTheDocument();
  });

  test("an unanchored partner leaves the signed verdict incomplete, naming the slot", async () => {
    const { record, keys } = await buildFixture();
    const { signed, ourFingerprint } = await buildSignedFixture(record);
    await mountVerifyScreen();

    await uploadAt(0, jsonFile("rec.json", serializeExchangeRecord(record)));
    await uploadAt(
      1,
      jsonFile("rec.keys.json", serializeVerificationKeys(keys)),
    );
    await clickSettled(
      page.getByRole("button", {
        name: "Check the partner's signatures with the signed receipt",
      }),
    );
    await uploadTo(
      "Signed receipt",
      jsonFile("receipt.json", serializeDualSignedRecord(signed)),
    );
    await userEvent.fill(
      page.getByLabelText(OWN_FINGERPRINT_LABEL),
      ourFingerprint,
    );
    await clickSettled(
      page.getByRole("button", { name: "Verify with signed receipt" }),
    );

    await expect
      .element(
        page.getByTestId("verdict").getByText("Signed receipt incomplete"),
      )
      .toBeInTheDocument();
    await expect
      .element(
        page.getByText(
          "Nothing you supplied confirms who holds the responder's certificate",
          { exact: false },
        ),
      )
      .toBeInTheDocument();
  });

  test("a fingerprint that is not a fingerprint gates the run rather than reaching it", async () => {
    const { record, keys } = await buildFixture();
    await mountVerifyScreen();

    await uploadAt(0, jsonFile("rec.json", serializeExchangeRecord(record)));
    await uploadAt(
      1,
      jsonFile("rec.keys.json", serializeVerificationKeys(keys)),
    );
    await expect
      .element(page.getByRole("button", { name: "Verify", exact: true }))
      .toBeEnabled();

    await clickSettled(
      page.getByRole("button", {
        name: "Check the partner's signatures with the signed receipt",
      }),
    );
    await userEvent.fill(
      page.getByLabelText(PARTNER_FINGERPRINT_LABEL),
      "not-a-fingerprint",
    );
    // A malformed pin is reported as its own fault, and no run can turn it into
    // "the partner's certificate does not match".
    await expect
      .element(page.getByText("43 characters", { exact: false }))
      .toBeInTheDocument();
    await expect
      .element(page.getByRole("button", { name: "Verify", exact: true }))
      .toBeDisabled();
  });

  test("re-pinning the partner's fingerprint after a joint verify clears both verdicts", async () => {
    const { signed } = await verifyRecordAndSignedRecord();

    // A fingerprint that anchors nothing in the partner's slot: the signed
    // panel goes, and the record verdict's note must not be left behind
    // pointing at signatures checked below.
    await userEvent.fill(
      page.getByLabelText(PARTNER_FINGERPRINT_LABEL),
      await computeCertificateFingerprint(signed.initiator.certificate),
    );

    await expectBothVerdictsGone();
  });

  test("changing your own fingerprint after a joint verify clears both verdicts", async () => {
    const { signed } = await verifyRecordAndSignedRecord();

    await userEvent.fill(
      page.getByLabelText(OWN_FINGERPRINT_LABEL),
      await computeCertificateFingerprint(signed.responder.certificate),
    );

    await expectBothVerdictsGone();
  });

  test("swapping the signed receipt after a joint verify clears both verdicts", async () => {
    const { record } = await verifyRecordAndSignedRecord();
    const { signed: otherSigned } = await buildSignedFixture(record);

    await uploadTo(
      "Signed receipt",
      jsonFile("other-receipt.json", serializeDualSignedRecord(otherSigned)),
    );

    await expectBothVerdictsGone();
  });

  // The recurring case: the same two parties run the same exchange again. Both
  // identities and the agreed-terms hash are byte-identical across those runs, so
  // what separates them is the run binder the two artifacts have -- which the
  // verdict does compare. This is the UI half of that defense: the previous run's
  // receipt is dropped when this run's record is loaded, rather than left to be
  // verified beside it and reported as a mismatch.
  test("a record from the next run of the same exchange drops the previous receipt", async () => {
    await verifyRecordAndSignedRecord();
    const { record: nextRecord, keys: nextKeys } =
      await buildFixture("bmV4dFJ1bkJpbmRlcg");

    await uploadAt(
      0,
      jsonFile("rec2.json", serializeExchangeRecord(nextRecord)),
    );
    await uploadAt(
      1,
      jsonFile("rec2.keys.json", serializeVerificationKeys(nextKeys)),
    );
    await expect
      .element(page.getByText("alcove-receipt-x.json", { exact: true }))
      .not.toBeInTheDocument();

    await clickSettled(
      page.getByRole("button", { name: "Verify", exact: true }),
    );

    await expect
      .element(page.getByText("What was checked"))
      .toBeInTheDocument();
    await expect
      .element(page.getByTestId("verdict").getByText("Signed receipt verified"))
      .not.toBeInTheDocument();
    await expect
      .element(
        page.getByText("Your partner's signatures are not checked", {
          exact: false,
        }),
      )
      .toBeInTheDocument();
  });

  test("one re-supplied CSV does not gate a run that only checks the signed record", async () => {
    const { record } = await buildFixture();
    const { signed, ourFingerprint, partnerFingerprint } =
      await buildSignedFixture(record);
    await mountVerifyScreen();

    // Neither the record nor its keys is loaded, so nothing this run does
    // reads the re-supplied CSVs -- one of them dropped must not block it.
    await clickSettled(
      page.getByRole("button", {
        name: "Re-supply your files to open the commitments",
      }),
    );
    await uploadAt(3, csvFile("input.csv", INPUT_CSV));
    await clickSettled(
      page.getByRole("button", {
        name: "Check the partner's signatures with the signed receipt",
      }),
    );
    await uploadTo(
      "Signed receipt",
      jsonFile("receipt.json", serializeDualSignedRecord(signed)),
    );
    await userEvent.fill(
      page.getByLabelText(PARTNER_FINGERPRINT_LABEL),
      partnerFingerprint,
    );
    await userEvent.fill(
      page.getByLabelText(OWN_FINGERPRINT_LABEL),
      ourFingerprint,
    );

    await expect
      .element(page.getByRole("button", { name: "Verify with signed receipt" }))
      .toBeEnabled();
    await clickSettled(
      page.getByRole("button", { name: "Verify with signed receipt" }),
    );

    // The signed leg ran: both certificates are anchored, and what holds the
    // verdict short of verified is the absent record, not the CSV pair.
    await expect
      .element(
        page.getByTestId("verdict").getByText("Signed receipt incomplete"),
      )
      .toBeInTheDocument();
    await expect
      .element(
        page.getByText("Matches the value under Your partner's fingerprint"),
      )
      .toBeInTheDocument();
  });

  test("one re-supplied CSV gates the signed section's run once the record is loaded", async () => {
    const { record, keys } = await buildFixture();
    const { signed, partnerFingerprint } = await buildSignedFixture(record);
    await mountVerifyScreen();

    await uploadAt(0, jsonFile("rec.json", serializeExchangeRecord(record)));
    await uploadAt(
      1,
      jsonFile("rec.keys.json", serializeVerificationKeys(keys)),
    );
    await clickSettled(
      page.getByRole("button", {
        name: "Re-supply your files to open the commitments",
      }),
    );
    await uploadAt(3, csvFile("input.csv", INPUT_CSV));
    await clickSettled(
      page.getByRole("button", {
        name: "Check the partner's signatures with the signed receipt",
      }),
    );
    await uploadTo(
      "Signed receipt",
      jsonFile("receipt.json", serializeDualSignedRecord(signed)),
    );
    await userEvent.fill(
      page.getByLabelText(PARTNER_FINGERPRINT_LABEL),
      partnerFingerprint,
    );

    // Every button starts the same run, and this one reconstructs from the
    // re-supplied files: starting it from the signed section would open the
    // commitments no more than starting it from the top would.
    await expect
      .element(page.getByRole("button", { name: "Verify with signed receipt" }))
      .toBeDisabled();
    await expect
      .element(page.getByRole("button", { name: "Verify", exact: true }))
      .toBeDisabled();
  });
});
