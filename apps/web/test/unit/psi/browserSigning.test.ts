import { describe, expect, test } from "vitest";

import {
  computeCertificateFingerprint,
  generateSigningIdentity,
} from "@alcove/core";

import {
  BROWSER_SIGNING_OFF,
  NO_SIGNING_IDENTITY_PROBLEM,
  browserSigner,
  browserSigningProblem,
  signingNameProblem,
} from "../../../src/psi/browserSigning.js";
import { signedRunReceipt } from "../../../src/psi/signedRunReceipt.js";

import type { DualSignedRecord, SigningKeyHandle } from "@alcove/core";
import type { BrowserSigningIdentity } from "../../../src/psi/signingIdentityStore.js";

const HANDLE = { certificate: {} } as unknown as SigningKeyHandle;

const IDENTITY: BrowserSigningIdentity = {
  fingerprint: "f".repeat(43),
  name: "County Health Dept",
  handle: HANDLE,
};

describe("browserSigningProblem", () => {
  test("an exchange that signs nothing has no problem and no signer", () => {
    expect(browserSigningProblem(BROWSER_SIGNING_OFF, "Anyone")).toBe(
      undefined,
    );
    expect(browserSigner(BROWSER_SIGNING_OFF)).toBe(undefined);
  });

  test("a signing exchange with no identity chosen cannot start", () => {
    const choice = { kind: "on", identity: undefined } as const;
    expect(browserSigningProblem(choice, "County Health Dept")).toBe(
      NO_SIGNING_IDENTITY_PROBLEM,
    );
    expect(browserSigner(choice)).toBe(undefined);
  });

  test("a party name the identity does not sign as says a new identity is needed, in one sentence", () => {
    const choice = { kind: "on", identity: IDENTITY } as const;
    const problem = browserSigningProblem(choice, "County Health Department");
    expect(problem).toBe(signingNameProblem("County Health Dept"));
    expect(problem).toBe(
      'A different name needs a new identity: this one signs as "County Health Dept".',
    );
  });

  test("the identity's own name passes, and its handle is the signer", () => {
    const choice = { kind: "on", identity: IDENTITY } as const;
    expect(browserSigningProblem(choice, "County Health Dept")).toBe(undefined);
    expect(browserSigner(choice)).toBe(HANDLE);
  });
});

describe("signedRunReceipt", () => {
  test("each role reads its own fingerprint from its own block and the partner's from the other", async () => {
    const initiator = await generateSigningIdentity("County Health Dept");
    const responder = await generateSigningIdentity("State Education Agency");
    const record = {
      initiator: { certificate: initiator.certificate, signature: "x" },
      responder: { certificate: responder.certificate, signature: "y" },
    } as unknown as DualSignedRecord;
    const initiatorFingerprint = await computeCertificateFingerprint(
      initiator.certificate,
    );
    const responderFingerprint = await computeCertificateFingerprint(
      responder.certificate,
    );

    await expect(signedRunReceipt(record, "initiator")).resolves.toEqual({
      record,
      ownFingerprint: initiatorFingerprint,
      partnerFingerprint: responderFingerprint,
    });
    await expect(signedRunReceipt(record, "responder")).resolves.toEqual({
      record,
      ownFingerprint: responderFingerprint,
      partnerFingerprint: initiatorFingerprint,
    });
  });
});
