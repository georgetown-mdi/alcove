import fs from "node:fs";
import path from "node:path";

import { afterEach, expect, test } from "vitest";

import {
  SIGNED_RECEIPT_VERSION,
  serializeDualSignedRecord,
  signReceiptContent,
} from "@alcove/records/signedReceipt";
import {
  buildExchangeRecord,
  exchangeRecordWithoutTerms,
  serializeExchangeRecord,
  serializeVerificationKeys,
} from "@alcove/records/exchangeRecord";
import {
  generateSigningIdentity,
  signingKeyHandleFromIdentity,
} from "@alcove/signing/signingIdentity";
import { AGREED_TERMS_VERSION } from "@alcove/records/agreedTerms";
import { cliEntry } from "@alcove/testkit/cliParty";
import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";
import { snakeizeKeys } from "@alcove/document-schema/camelizeKeys";
import { stringify as stringifyYaml } from "yaml";
import { trackScratchDirs } from "@alcove/testkit/scratchDirs";

import { runVerifyChild } from "@jobs/verifyChild";

import type { LinkageTerms } from "@alcove/linkage-terms/linkageTermsSchema";

// The console's verify child, run with the built CLI over a working folder
// holding the partner's copy of the signed receipt.

const { scratchDir, cleanup } = trackScratchDirs();

afterEach(() => {
  cleanup();
});

const BINDER = "YmluZGVy";

const localTerms: LinkageTerms = {
  ...getDefaultLinkageTerms("County Health"),
  payload: { send: [] },
};
const partnerTerms: LinkageTerms = {
  ...getDefaultLinkageTerms("State Education"),
  payload: { send: [] },
};

/** A working folder holding this party's record, at version 1 where one is
 * asked for, its keys, its configuration, and the partner's copy of the
 * receipt, which holds this party's terms. */
async function workingFolder(
  configTerms: LinkageTerms,
  { versionOne = false } = {},
): Promise<string> {
  const folder = scratchDir("verify-partner-receipt");
  const { record, keys } = await buildExchangeRecord({
    localTerms,
    partnerTerms,
    receiptBinder: BINDER,
    contributedLinkageFields: localTerms.linkageFields.map(
      (field) => field.name,
    ),
    outcome: "completed",
    certificateMismatchObserved: false,
    recordsExposed: 1,
    localPayloadSent: { columns: [], rows: [] },
    partnerPayloadReceived: { columns: [], rows: [] },
    createdAt: "2026-01-02T03:04:05.000Z",
  });
  const content = {
    termsHash: record.termsHash,
    initiatorToResponderPayload: "aTJyUGF5bG9hZA",
    responderToInitiatorPayload: "cjJpUGF5bG9hZA",
    binder: BINDER,
  };
  const signedBy = async (
    identity: string,
    role: "initiator" | "responder",
  ) => {
    const signer = await generateSigningIdentity(identity);
    return {
      certificate: signer.certificate,
      signature: await signReceiptContent(
        await signingKeyHandleFromIdentity(signer),
        content,
        role,
      ),
    };
  };
  const write = (name: string, text: string) =>
    fs.writeFileSync(path.join(folder, name), text);
  write(
    "r.json",
    versionOne
      ? JSON.stringify(exchangeRecordWithoutTerms(record))
      : serializeExchangeRecord(record),
  );
  write("r.keys.json", serializeVerificationKeys(keys));
  write(
    "receipt.json",
    serializeDualSignedRecord({
      version: SIGNED_RECEIPT_VERSION,
      content,
      initiator: await signedBy("County Health", "initiator"),
      responder: await signedBy("State Education", "responder"),
      partnerTerms: localTerms,
    }),
  );
  write(
    "alcove.yaml",
    stringifyYaml(snakeizeKeys({ linkageTerms: configTerms })),
  );
  return folder;
}

async function verify(cwd: string) {
  const result = await runVerifyChild({
    binaryPath: cliEntry,
    files: {
      record: "./r.json",
      signedRecord: "./receipt.json",
      configFile: "./alcove.yaml",
    },
    partnerFingerprints: [],
    cwd,
    childEnv: { XDG_CONFIG_HOME: scratchDir("verify-account") },
  });
  if (result.kind !== "verdict")
    throw new Error(`no verdict: ${JSON.stringify(result)}`);
  return result;
}

test("the partner's copy of the receipt and your configuration do not fail a good exchange", async () => {
  const { verdict, report } = await verify(await workingFolder(localTerms));
  // No input, result or fingerprint is supplied, so neither verdict here is
  // more than incomplete.
  expect(verdict).toBe("incomplete");
  expect(report).toContain("agreed-terms hash: re-derives and matches");
  expect(report).not.toContain("DOES NOT MATCH");
});

test("a version 1 record takes the terms from the file beside it", async () => {
  const folder = await workingFolder(localTerms, { versionOne: true });
  const withoutFile = await verify(folder);
  expect(withoutFile.verdict).toBe("incomplete");
  expect(withoutFile.report).toContain(
    "agreed-terms hash: not checked (the signed receipt holds your terms, " +
      "not your partner's; save either party's agreed-terms file as " +
      "./r.terms.json, or pass your own copy of the signed receipt with " +
      "--signed-record)",
  );

  for (const [first, second] of [
    [localTerms, partnerTerms],
    [partnerTerms, localTerms],
  ] as const) {
    fs.writeFileSync(
      path.join(folder, "r.terms.json"),
      JSON.stringify({
        version: AGREED_TERMS_VERSION,
        localTerms: first,
        partnerTerms: second,
      }),
    );
    const withFile = await verify(folder);
    expect(withFile.verdict).toBe("incomplete");
    expect(withFile.report).toContain(
      "agreed-terms hash: re-derives and matches",
    );
    expect(withFile.report).not.toContain("DOES NOT MATCH");
  }
});

test("a record whose partner's name was changed fails, and the report names it", async () => {
  const folder = await workingFolder(localTerms);
  const recordFile = path.join(folder, "r.json");
  fs.writeFileSync(
    recordFile,
    JSON.stringify({
      ...(JSON.parse(fs.readFileSync(recordFile, "utf8")) as object),
      partnerIdentity: "City Hospital",
    }),
  );
  const { verdict, report } = await verify(folder);
  expect(verdict).toBe("failed");
  expect(report).toContain(
    'partner\'s name: DOES NOT MATCH. The record says "City Hospital"; its ' +
      'terms say "State Education".',
  );
});

test("a configuration changed since still fails", async () => {
  const folder = await workingFolder({ ...localTerms, date: "2020-02-02" });
  const { verdict, report } = await verify(folder);
  expect(verdict).toBe("failed");
  expect(report).toContain("agreed-terms hash: DOES NOT MATCH");
});
