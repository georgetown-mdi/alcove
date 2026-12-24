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
} from "@alcove/core/records/signedReceipt";
import {
  buildExchangeRecord,
  serializeExchangeRecord,
  serializeVerificationKeys,
} from "@alcove/core/records/exchangeRecord";
import {
  computeCertificateFingerprint,
  generateSigningIdentity,
  serializeCertificate,
  serializeSigningIdentity,
  signingKeyHandleFromIdentity,
} from "@alcove/core/records/signingIdentity";

import {
  createSigningIdentity,
  deleteSigningIdentity,
  getSigningIdentity,
  signingCertificateFile,
} from "@psi/signingIdentityStore";
import { VerifyReceiptScreen } from "@exchange/VerifyReceiptScreen";

import { clickSettled, disclosurePanelMoving } from "./collapsePanels";
import { createAppMount, flushPendingUpdates } from "./renderApp";
import { startPageTrace } from "./pageTrace";

import type {
  CommittedPayload,
  ExchangeRecord,
  VerificationKeys,
} from "@alcove/core/records/exchangeRecord";
import type {
  DualSignedRecord,
  ReceiptContent,
} from "@alcove/core/records/signedReceipt";
import type {
  SigningCertificate,
  SigningIdentity,
} from "@alcove/core/records/signingIdentity";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";

import type { AssociationTable } from "@alcove/core/psi/associationTable";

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

// The hash covers the send set the run stated from its metadata, so the
// pasted configuration discloses the column LOCAL_TERMS names.
const LOCAL_CONFIG = {
  linkage_terms: LOCAL_TERMS,
  metadata: [
    { name: "pid", type: "other", role: "identifier", is_payload: false },
    { name: "ssn", type: "ssn", role: "linkage", is_payload: false },
    { name: "dose", type: "other", role: "payload", is_payload: true },
  ],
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

async function buildFixture(receiptBinder = RECEIPT_BINDER): Promise<{
  record: ExchangeRecord;
  keys: VerificationKeys;
}> {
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
  ourIdentity: SigningIdentity;
  ourCertificate: SigningCertificate;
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
    ourIdentity: us,
    ourCertificate: us.certificate,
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

const app = createAppMount();

// A chosen-file card renders beside the dropzone that took the file, under the
// parent the two share, so a settle signal is read from that region alone: a
// card some other dropzone holds says nothing about this upload.
function fileCardRegion(input: Element): Element {
  const region = input.parentElement?.closest("[aria-label]")?.parentElement;
  if (region === null || region === undefined)
    throw new Error("no labelled dropzone encloses this file input");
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
    page.elementLocator(fileCardRegion(input)).getByText(file.name).elements()
      .length;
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
    () => document.querySelector(`[aria-label="${label}"] input[type="file"]`),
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
  const { signed, ourCertificate, partnerFingerprint } =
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
    page.getByLabelText("Your partner's certificate fingerprint"),
    partnerFingerprint,
  );
  await uploadTo(
    "Your exported certificate",
    jsonFile("certificate.json", serializeCertificate(ourCertificate)),
  );
  await clickSettled(
    page.getByRole("button", { name: "Verify with the signed receipt" }),
  );

  await expect
    .element(page.getByText("Signed receipt verified"))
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
    .element(page.getByText("Signed receipt verified"))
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

    // Paste both parties' linkage terms so the agreed-terms hash is checked too.
    await userEvent.fill(
      page.getByLabelText("Your linkage terms"),
      JSON.stringify(LOCAL_CONFIG),
    );
    await clickSettled(
      page.getByRole("button", { name: "Load these terms" }).first(),
    );
    await userEvent.fill(
      page.getByLabelText("Your partner's linkage terms"),
      JSON.stringify(PARTNER_TERMS),
    );
    await clickSettled(
      page.getByRole("button", { name: "Load these terms" }).nth(1),
    );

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
    let releaseFirstRead = (): void => {};
    const firstReadHeld = new Promise<void>((resolve) => {
      releaseFirstRead = resolve;
    });
    const realText = Blob.prototype.text;
    const textSpy = vi
      .spyOn(Blob.prototype, "text")
      .mockImplementation(function (this: Blob) {
        const read = realText.call(this);
        return this instanceof File && this.name === "first-record.json"
          ? firstReadHeld.then(() => read)
          : read;
      });
    onTestFinished(() => {
      textSpy.mockRestore();
    });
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

  test("a first run's record re-derives its hash from the configuration the fill wrote", async () => {
    // The run stated its send set from the metadata and left receive unset; the
    // configuration pasted here is the one the fill wrote afterwards, receive
    // recorded and send still unset.
    const { record, keys } = await buildFixture();
    await mountVerifyScreen();
    await uploadAt(
      0,
      jsonFile("alcove-record-x.json", serializeExchangeRecord(record)),
    );
    await uploadAt(
      1,
      jsonFile("alcove-record-x.keys.json", serializeVerificationKeys(keys)),
    );
    await clickSettled(
      page.getByRole("button", {
        name: "Re-supply your files to open the commitments",
      }),
    );
    const postFillConfig = {
      linkage_terms: {
        ...LOCAL_TERMS,
        payload: { receive: [{ name: "clinic" }] },
      },
      metadata: [
        { name: "pid", type: "other", role: "identifier", is_payload: false },
        { name: "ssn", type: "ssn", role: "linkage", is_payload: false },
        { name: "dose", type: "other", role: "payload", is_payload: true },
      ],
    };
    await userEvent.fill(
      page.getByLabelText("Your linkage terms"),
      JSON.stringify(postFillConfig),
    );
    await clickSettled(
      page.getByRole("button", { name: "Load these terms" }).first(),
    );
    await userEvent.fill(
      page.getByLabelText("Your partner's linkage terms"),
      JSON.stringify(PARTNER_TERMS),
    );
    await clickSettled(
      page.getByRole("button", { name: "Load these terms" }).nth(1),
    );
    await clickSettled(
      page.getByRole("button", { name: "Verify with these files" }),
    );
    await expect
      .element(page.getByText("Re-derives and matches"))
      .toBeInTheDocument();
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
      .element(page.getByText("This record could not be used"))
      .toBeInTheDocument();
    // The chosen file card stays: the input was not cleared.
    await expect.element(page.getByText("rec.json")).toBeInTheDocument();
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

  // A rejected read is named in the slot's alert, not left unhandled.
  test.each([
    { label: "Exchange record", title: "This record could not be used" },
    { label: "Verification keys", title: "These keys could not be used" },
    { label: "Signed receipt", title: "This signed receipt could not be used" },
    {
      label: "Your exported certificate",
      title: "This certificate could not be used",
    },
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

      await uploadTo(label, jsonFile(unreadableName, "{}"));

      await expect
        .element(page.getByRole("alert").filter({ hasText: title }))
        .toHaveTextContent(
          `${title}Could not read the file "${unreadableName}". Check that it still exists and that you can open it, then choose it again.`,
        );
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

  test("loading different partner terms after a verdict clears the stale verdict", async () => {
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
    await userEvent.fill(
      page.getByLabelText("Your linkage terms"),
      JSON.stringify(LOCAL_CONFIG),
    );
    await clickSettled(
      page.getByRole("button", { name: "Load these terms" }).first(),
    );
    await userEvent.fill(
      page.getByLabelText("Your partner's linkage terms"),
      JSON.stringify(PARTNER_TERMS),
    );
    await clickSettled(
      page.getByRole("button", { name: "Load these terms" }).nth(1),
    );
    await clickSettled(
      page.getByRole("button", { name: "Verify with these files" }),
    );
    await expect.element(page.getByText("Verified")).toBeInTheDocument();
    await expect
      .element(page.getByText("Re-derives and matches"))
      .toBeInTheDocument();

    // Loading different partner terms changes what a re-run would consume, so
    // the stale verdict (still claiming "Re-derives and matches") must not be
    // left on screen -- it must disappear until Verify runs again.
    const otherPartnerTerms: LinkageTerms = {
      ...PARTNER_TERMS,
      identity: "Party C",
    };
    await userEvent.fill(
      page.getByLabelText("Your partner's linkage terms"),
      JSON.stringify(otherPartnerTerms),
    );
    await clickSettled(
      page.getByRole("button", { name: "Load these terms" }).nth(1),
    );
    await expect.element(page.getByText("Verified")).not.toBeInTheDocument();
    await expect
      .element(page.getByText("Re-derives and matches"))
      .not.toBeInTheDocument();
  });

  test("loading a new record file clears previously re-supplied files and terms", async () => {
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

    // Swap in a different (still valid) record: the stale re-supply state from
    // the previous exchange must not silently feed the next verify.
    await uploadAt(0, jsonFile("rec2.json", serializeExchangeRecord(record)));
    await expect.element(page.getByText("input.csv")).not.toBeInTheDocument();
    await expect.element(page.getByText("result.csv")).not.toBeInTheDocument();
  });

  test("loading a new record file empties the terms paste buffers", async () => {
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
    await userEvent.fill(
      page.getByLabelText("Your partner's linkage terms"),
      JSON.stringify(PARTNER_TERMS),
    );
    await clickSettled(
      page.getByRole("button", { name: "Load these terms" }).nth(1),
    );
    await expect
      .element(page.getByText("Loaded.", { exact: true }))
      .toBeInTheDocument();

    // The parsed terms are dropped with the rest of the previous exchange's
    // re-supply, so the text they were parsed from must go with them: left
    // behind, it invites re-importing the previous partnership's terms against
    // this record.
    await uploadAt(0, jsonFile("rec2.json", serializeExchangeRecord(record)));
    await expect
      .element(page.getByLabelText("Your partner's linkage terms"))
      .toHaveValue("");
    await expect
      .element(page.getByText("Loaded.", { exact: true }))
      .not.toBeInTheDocument();
  });

  test("editing a terms buffer after a verdict withdraws that parse and the verdict", async () => {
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
    await userEvent.fill(
      page.getByLabelText("Your linkage terms"),
      JSON.stringify(LOCAL_CONFIG),
    );
    await clickSettled(
      page.getByRole("button", { name: "Load these terms" }).first(),
    );
    await userEvent.fill(
      page.getByLabelText("Your partner's linkage terms"),
      JSON.stringify(PARTNER_TERMS),
    );
    await clickSettled(
      page.getByRole("button", { name: "Load these terms" }).nth(1),
    );
    await clickSettled(
      page.getByRole("button", { name: "Verify with these files" }),
    );
    await expect.element(page.getByText("Verified")).toBeInTheDocument();
    const loadedBadges = page.getByText("Loaded.", { exact: true });
    await expect.element(loadedBadges.nth(1)).toBeInTheDocument();

    // Typing over the imported document leaves a value on screen that was never
    // imported: the badge and the verdict computed from the previous parse must
    // not describe it.
    await userEvent.fill(
      page.getByLabelText("Your partner's linkage terms"),
      JSON.stringify({ ...PARTNER_TERMS, identity: "Party C" }),
    );
    await expect.element(loadedBadges.nth(1)).not.toBeInTheDocument();
    await expect.element(loadedBadges.first()).toBeInTheDocument();
    await expect.element(page.getByText("Verified")).not.toBeInTheDocument();
    await expect
      .element(page.getByText("What was checked"))
      .not.toBeInTheDocument();
  });

  test("a signed receipt with both certificates anchored reaches the signed verified verdict", async () => {
    const { record, keys } = await buildFixture();
    const { signed, ourCertificate, partnerFingerprint } =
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
      page.getByLabelText("Your partner's certificate fingerprint"),
      partnerFingerprint,
    );
    await uploadTo(
      "Your exported certificate",
      jsonFile("certificate.json", serializeCertificate(ourCertificate)),
    );
    await clickSettled(
      page.getByRole("button", { name: "Verify with the signed receipt" }),
    );

    await expect
      .element(page.getByText("Signed receipt verified"))
      .toBeInTheDocument();
    await expect
      .element(page.getByText("Matches the fingerprint you entered"))
      .toBeInTheDocument();
    await expect
      .element(page.getByText("Is the certificate you supplied as your own"))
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

  test("a receipt signed with a browser identity reaches the signed verified verdict with the certificate the web app saves", async () => {
    const { record, keys } = await buildFixture();
    const made = await createSigningIdentity(LOCAL_IDENTITY);
    made.file.discard();
    onTestFinished(() => deleteSigningIdentity(made.identity.fingerprint));
    const signer = (await getSigningIdentity(made.identity.fingerprint))
      ?.handle;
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
    const saved = signingCertificateFile(made.identity);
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
      jsonFile("alcove-receipt-x.json", serializeDualSignedRecord(signed)),
    );
    await userEvent.fill(
      page.getByLabelText("Your partner's certificate fingerprint"),
      await computeCertificateFingerprint(partner.certificate),
    );
    await uploadTo(
      "Your exported certificate",
      jsonFile(saved.fileName, saved.contents),
    );
    await clickSettled(
      page.getByRole("button", { name: "Verify with the signed receipt" }),
    );

    await expect
      .element(page.getByText("Signed receipt verified"))
      .toBeInTheDocument();
    await expect
      .element(page.getByText("Is the certificate you supplied as your own"))
      .toBeInTheDocument();
  });

  test("another browser identity's saved certificate does not verify a receipt the first identity signed", async () => {
    const { record, keys } = await buildFixture();
    const first = await createSigningIdentity(LOCAL_IDENTITY);
    first.file.discard();
    onTestFinished(() => deleteSigningIdentity(first.identity.fingerprint));
    const second = await createSigningIdentity("Party C");
    second.file.discard();
    onTestFinished(() => deleteSigningIdentity(second.identity.fingerprint));
    const signer = (await getSigningIdentity(first.identity.fingerprint))
      ?.handle;
    if (signer === undefined) throw new Error("the identity was not stored");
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
    const other = signingCertificateFile(second.identity);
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
      jsonFile("alcove-receipt-x.json", serializeDualSignedRecord(signed)),
    );
    await userEvent.fill(
      page.getByLabelText("Your partner's certificate fingerprint"),
      await computeCertificateFingerprint(partner.certificate),
    );
    await uploadTo(
      "Your exported certificate",
      jsonFile(other.fileName, other.contents),
    );
    await clickSettled(
      page.getByRole("button", { name: "Verify with the signed receipt" }),
    );

    await expect
      .element(page.getByText("Signed receipt verification failed"))
      .toBeInTheDocument();
    expect(page.getByText("Signed receipt verified").query()).toBeNull();
    expect(
      page.getByText("Is the certificate you supplied as your own").query(),
    ).toBeNull();
  });

  // A run whose receipt holds the partner's terms and whose operator pastes only
  // its own: the record, its keys, the retained CSVs, this party's terms, and
  // the receipt with both certificates anchored.
  async function verifyWithTermsFromTheReceipt(): Promise<void> {
    const { record, keys } = await buildFixture();
    const { signed, ourCertificate, partnerFingerprint } =
      await buildSignedFixture(record, PARTNER_TERMS);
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
    await userEvent.fill(
      page.getByLabelText("Your linkage terms"),
      JSON.stringify(LOCAL_CONFIG),
    );
    await clickSettled(
      page.getByRole("button", { name: "Load these terms" }).first(),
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
      page.getByLabelText("Your partner's certificate fingerprint"),
      partnerFingerprint,
    );
    await uploadTo(
      "Your exported certificate",
      jsonFile("certificate.json", serializeCertificate(ourCertificate)),
    );
    await clickSettled(
      page.getByRole("button", { name: "Verify with the signed receipt" }),
    );
  }

  test("the terms a loaded receipt holds check the agreed-terms hash", async () => {
    // Nothing is pasted into the partner's box: the half it would supply is the
    // copy the receipt's unsigned envelope holds.
    await verifyWithTermsFromTheReceipt();

    await expect
      .element(page.getByText("Re-derives and matches"))
      .toBeInTheDocument();
    await expect
      .element(page.getByText("Signed receipt verified"))
      .toBeInTheDocument();
  });

  test("pasted partner terms are used in place of the receipt's copy", async () => {
    await verifyWithTermsFromTheReceipt();
    await expect
      .element(page.getByText("Re-derives and matches"))
      .toBeInTheDocument();

    // A document that is not this exchange's: it is what the re-run reads, so
    // the line the receipt's own copy had verified reports a mismatch.
    await userEvent.fill(
      page.getByLabelText("Your partner's linkage terms"),
      JSON.stringify({ ...PARTNER_TERMS, date: "2025-02-02" }),
    );
    await clickSettled(
      page.getByRole("button", { name: "Load these terms" }).nth(1),
    );
    await clickSettled(
      page.getByRole("button", { name: "Verify with these files" }),
    );

    await expect.element(page.getByText("Does not match")).toBeInTheDocument();
    await expect
      .element(page.getByText("Re-derives and matches"))
      .not.toBeInTheDocument();
  });

  test("an unanchored partner leaves the signed verdict incomplete, naming the slot", async () => {
    const { record, keys } = await buildFixture();
    const { signed, ourCertificate } = await buildSignedFixture(record);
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
    await uploadTo(
      "Your exported certificate",
      jsonFile("certificate.json", serializeCertificate(ourCertificate)),
    );
    await clickSettled(
      page.getByRole("button", { name: "Verify with the signed receipt" }),
    );

    await expect
      .element(page.getByText("Signed receipt incomplete"))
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

  test("the signing identity file is refused where the exported certificate belongs", async () => {
    const { record } = await buildFixture();
    const { ourIdentity } = await buildSignedFixture(record);
    await mountVerifyScreen();

    await clickSettled(
      page.getByRole("button", {
        name: "Check the partner's signatures with the signed receipt",
      }),
    );
    await uploadTo(
      "Your exported certificate",
      jsonFile("signing-identity.json", serializeSigningIdentity(ourIdentity)),
    );

    await expect
      .element(page.getByText("This certificate could not be used"))
      .toBeInTheDocument();
    await expect
      .element(page.getByText("private signing key", { exact: false }))
      .toBeInTheDocument();
    // The file card stays: the input was not cleared, so the user can swap it.
    await expect
      .element(page.getByText("signing-identity.json"))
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
      page.getByLabelText("Your partner's certificate fingerprint"),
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
      page.getByLabelText("Your partner's certificate fingerprint"),
      await computeCertificateFingerprint(signed.initiator.certificate),
    );

    await expectBothVerdictsGone();
  });

  test("swapping the certificate after a joint verify clears both verdicts", async () => {
    const { signed } = await verifyRecordAndSignedRecord();

    await uploadTo(
      "Your exported certificate",
      jsonFile(
        "other-certificate.json",
        serializeCertificate(signed.responder.certificate),
      ),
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
      .element(page.getByText("alcove-receipt-x.json"))
      .not.toBeInTheDocument();

    await clickSettled(
      page.getByRole("button", { name: "Verify", exact: true }),
    );

    await expect
      .element(page.getByText("What was checked"))
      .toBeInTheDocument();
    await expect
      .element(page.getByText("Signed receipt verified"))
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
    const { signed, ourCertificate, partnerFingerprint } =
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
      page.getByLabelText("Your partner's certificate fingerprint"),
      partnerFingerprint,
    );
    await uploadTo(
      "Your exported certificate",
      jsonFile("certificate.json", serializeCertificate(ourCertificate)),
    );

    await expect
      .element(
        page.getByRole("button", { name: "Verify with the signed receipt" }),
      )
      .toBeEnabled();
    await clickSettled(
      page.getByRole("button", { name: "Verify with the signed receipt" }),
    );

    // The signed leg ran: both certificates are anchored, and what holds the
    // verdict short of verified is the absent record, not the CSV pair.
    await expect
      .element(page.getByText("Signed receipt incomplete"))
      .toBeInTheDocument();
    await expect
      .element(page.getByText("Matches the fingerprint you entered"))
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
      page.getByLabelText("Your partner's certificate fingerprint"),
      partnerFingerprint,
    );

    // Every button starts the same run, and this one reconstructs from the
    // re-supplied files: starting it from the signed section would open the
    // commitments no more than starting it from the top would.
    await expect
      .element(
        page.getByRole("button", { name: "Verify with the signed receipt" }),
      )
      .toBeDisabled();
    await expect
      .element(page.getByRole("button", { name: "Verify", exact: true }))
      .toBeDisabled();
  });
});
