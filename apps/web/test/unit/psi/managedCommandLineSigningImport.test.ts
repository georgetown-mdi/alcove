import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import PSI from "@openmined/psi.js";

import {
  computeCertificateFingerprint,
  generateSigningIdentity,
  serializeSigningIdentity,
  signingKeyHandleFromIdentity,
} from "@alcove/core/records/signingIdentity";
import { prepareForExchange, runExchange } from "@alcove/core/exchange";
import { createMessagePipe } from "@alcove/core/connection/messageConnection";
import { generateSharedSecret } from "@alcove/connection-settings/connection";
import { snakeizeKeys } from "@alcove/document-schema/camelizeKeys";
import { verifyDualSignedRecord } from "@alcove/core/records/signedReceiptVerification";

import { stringify as stringifyYaml } from "yaml";

import { composeManagedExchangeFile } from "@psi/managed/managedRecordBuild";
import { getManagedExchange } from "@psi/managed/managedExchangeStore";
import { importManagedCommandLinePair } from "@psi/managed/managedExchangeImport";
import { loadManagedSigner } from "@psi/managed/managedSigningIdentity";
import { loadSigningIdentityFile } from "@psi/signingIdentityStore";

import { createFakeIndexedDb } from "../../utils/fakeIndexedDb";

import type { CSVRow } from "@alcove/csv/file";
import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";

// A command-line exchange that signs its receipts, imported with its key file
// and the command line's identity file, runs in this browser against a
// command-line partner: the browser signs with the identity chosen at import,
// holds the partner to the pin the configuration carried, and the receipt the
// run produces verifies.

const psiLibrary = await PSI();

const OWN_PARTY = "County Health Dept";
const PARTNER_PARTY = "State Education Agency";

const terms = (identity: string): LinkageTerms => ({
  version: "1.0.0",
  identity,
  date: "2026-01-01",
  algorithm: "psi",
  linkageStrategy: "cascade",
  output: { expectsOutput: true, shareWithPartner: true },
  deduplicate: false,
  linkageFields: [{ name: "first_name", type: "first_name" }],
  linkageKeys: [{ name: "First name", elements: [{ field: "first_name" }] }],
});

const ownRows: Array<CSVRow> = [
  { first_name: "Carol" },
  { first_name: "Elizabeth" },
];
const partnerRows: Array<CSVRow> = [
  { first_name: "Carol" },
  { first_name: "Henry" },
];

beforeEach(() => {
  vi.stubGlobal("indexedDB", createFakeIndexedDb().factory);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

/** The alcove.yaml a command-line party signing as {@link OWN_PARTY} runs,
 * pinning `partnerPin`. */
function signingConfiguration(partnerPin: string): string {
  const document = composeManagedExchangeFile({
    connection: { channel: "webrtc", host: "signaling.example.org" },
    linkageTerms: terms(OWN_PARTY),
  });
  return stringifyYaml(
    snakeizeKeys({
      ...document,
      connection: { ...document.connection, role: "inviter" },
      signing: {
        mode: "certificate",
        identityFile: "./alcove-signing-identity.json",
        partnerFingerprint: partnerPin,
      },
    }),
  );
}

describe("a signing command-line exchange imported with its identity file", () => {
  test("runs against a command-line partner, and its receipt verifies", async () => {
    const partner = await generateSigningIdentity(PARTNER_PARTY);
    const partnerPin = await computeCertificateFingerprint(partner.certificate);
    const { identity: own } = await loadSigningIdentityFile(
      serializeSigningIdentity(await generateSigningIdentity(OWN_PARTY)),
    );

    const { record: imported } = await importManagedCommandLinePair(
      signingConfiguration(partnerPin),
      JSON.stringify({ sharedSecret: generateSharedSecret() }),
      undefined,
      { signingIdentity: own.fingerprint },
    );
    const record = await getManagedExchange(imported.id);
    if (record === undefined) throw new Error("the import stored nothing");
    expect(record.signingIdentity).toEqual({
      kind: "browser",
      fingerprint: own.fingerprint,
    });
    expect(record.exchangeFile.signing?.partnerFingerprint).toBe(partnerPin);

    const signer = await loadManagedSigner(record);
    if (signer === undefined) throw new Error("the record signs nothing");
    const sessionKey = new Uint8Array(32).fill(7);
    const [browserEnd, commandLineEnd] = createMessagePipe();
    const [browserRun] = await Promise.all([
      runExchange(
        browserEnd,
        "initiator",
        prepareForExchange(
          { linkageTerms: record.exchangeFile.linkageTerms },
          OWN_PARTY,
          ownRows,
          ["first_name"],
        ),
        {
          psiLibrary,
          signer,
          sessionKey,
          partnerFingerprint: record.exchangeFile.signing?.partnerFingerprint,
        },
      ),
      runExchange(
        commandLineEnd,
        "responder",
        prepareForExchange(
          { linkageTerms: terms(PARTNER_PARTY) },
          PARTNER_PARTY,
          partnerRows,
          ["first_name"],
        ),
        {
          psiLibrary,
          signer: await signingKeyHandleFromIdentity(partner),
          sessionKey,
          partnerFingerprint: own.fingerprint,
        },
      ),
    ]);

    const receipt = browserRun.signedReceipt;
    const exchangeRecord = browserRun.audit?.record;
    if (receipt === undefined || exchangeRecord === undefined)
      throw new Error("the run signed no receipt");
    const report = await verifyDualSignedRecord(receipt, {
      pinnedFingerprints: [partnerPin],
      localIdentity: { fingerprint: own.fingerprint, source: "named" },
      expectedIdentities: [OWN_PARTY, PARTNER_PARTY],
      expectedTermsHash: exchangeRecord.termsHash,
      recordReceiptBinder: exchangeRecord.receiptBinder ?? null,
    });
    expect(report.outcome).toBe("verified");
  });
});
