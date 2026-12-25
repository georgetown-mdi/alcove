import { describe, expect, test, vi } from "vitest";

import {
  computeCertificateFingerprint,
  generateSigningIdentity,
} from "@alcove/core/records/signingIdentity";

import {
  BROWSER_SIGNING_OFF,
  MAKING_SIGNING_KEY,
  NO_SIGNING_IDENTITY_PROBLEM,
  PARTNER_SIGNS_NO_IDENTITY_PROBLEM,
  PARTNER_SIGNS_RECEIPT_OFF_PROBLEM,
  acceptedInvitationPin,
  browserRunSigningOptions,
  browserSigner,
  browserSigningFingerprint,
  browserSigningProblem,
  resumeSigning,
  signingNameProblem,
} from "../../../src/psi/browserSigning.js";
import { signedRunReceipt } from "../../../src/psi/signedRunReceipt.js";

import type { BrowserSigningIdentity } from "../../../src/psi/signingIdentityStore.js";
import type { DualSignedRecord } from "@alcove/core/records/signedReceipt";
import type { SigningKeyHandle } from "@alcove/core/records/signingIdentity";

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

  test("a signing exchange whose key is being made says so, until one is chosen", () => {
    const party = "County Health Dept";
    expect(
      browserSigningProblem({ kind: "on", identity: undefined }, party, true),
    ).toBe(MAKING_SIGNING_KEY);
    expect(
      browserSigningProblem({ kind: "on", identity: IDENTITY }, party, true),
    ).toBe(undefined);
    expect(browserSigningProblem(BROWSER_SIGNING_OFF, party, true)).toBe(
      undefined,
    );
  });

  test("under a partner who signs, a receipt turned off cannot start, and no hold says to turn it off", () => {
    const party = "County Health Dept";
    const noKey = { kind: "on", identity: undefined } as const;
    expect(browserSigningProblem(BROWSER_SIGNING_OFF, party, false, true)).toBe(
      PARTNER_SIGNS_RECEIPT_OFF_PROBLEM,
    );
    expect(browserSigningProblem(noKey, party, false, true)).toBe(
      PARTNER_SIGNS_NO_IDENTITY_PROBLEM,
    );
    expect(browserSigningProblem(noKey, party, true, true)).toBe(
      MAKING_SIGNING_KEY,
    );
    expect(
      browserSigningProblem(
        { kind: "on", identity: IDENTITY },
        party,
        false,
        true,
      ),
    ).toBe(undefined);
  });

  test("a party name the identity does not sign as says a new identity is needed, in one sentence", () => {
    const choice = { kind: "on", identity: IDENTITY } as const;
    const problem = browserSigningProblem(choice, "County Health Department");
    expect(problem).toBe(signingNameProblem("County Health Dept"));
    expect(problem).toBe(
      'A different name needs a new key: this one signs as "County Health Dept".',
    );
  });

  test("the identity's own name passes, and its handle is the signer", () => {
    const choice = { kind: "on", identity: IDENTITY } as const;
    expect(browserSigningProblem(choice, "County Health Dept")).toBe(undefined);
    expect(browserSigner(choice)).toBe(HANDLE);
    expect(browserSigningFingerprint(choice)).toBe(IDENTITY.fingerprint);
  });

  test("an exchange that signs nothing, or has no identity chosen, keeps no fingerprint", () => {
    expect(browserSigningFingerprint(BROWSER_SIGNING_OFF)).toBe(undefined);
    expect(browserSigningFingerprint({ kind: "on", identity: undefined })).toBe(
      undefined,
    );
  });
});

describe("resumeSigning", () => {
  test("an invitation created without signing resumes unsigned, reading no identity", async () => {
    const read = vi.fn(() => Promise.resolve(IDENTITY));
    await expect(resumeSigning(undefined, read)).resolves.toEqual({
      kind: "unsigned",
    });
    expect(read).not.toHaveBeenCalled();
  });

  test("an identity still in this browser signs the resumed run", async () => {
    const read = vi.fn(() => Promise.resolve(IDENTITY));
    await expect(resumeSigning(IDENTITY.fingerprint, read)).resolves.toEqual({
      kind: "signed",
      identity: IDENTITY,
    });
    expect(read).toHaveBeenCalledWith(IDENTITY.fingerprint);
  });

  test.each<
    [
      string,
      (fingerprint: string) => Promise<BrowserSigningIdentity | undefined>,
    ]
  >([
    ["is gone from this browser", () => Promise.resolve(undefined)],
    [
      "fails its check or the store read",
      () =>
        Promise.reject(
          new Error("the stored signing key is not a private key"),
        ),
    ],
    [
      "comes back under another fingerprint",
      () => Promise.resolve({ ...IDENTITY, fingerprint: "g".repeat(43) }),
    ],
  ])(
    "an identity that %s holds the resume rather than running unsigned",
    async (_, read) => {
      await expect(resumeSigning(IDENTITY.fingerprint, read)).resolves.toEqual({
        kind: "identity-missing",
      });
    },
  );
});

describe("acceptedInvitationPin", () => {
  test("pins the inviter's fingerprint an invitation states", () => {
    expect(
      acceptedInvitationPin({
        inviterSigningFingerprint: IDENTITY.fingerprint,
      }),
    ).toEqual({ partnerFingerprint: IDENTITY.fingerprint });
  });

  test("an invitation stating none pins nothing, so the run pins at first contact", () => {
    expect(acceptedInvitationPin({})).toEqual({});
  });
});

describe("browserRunSigningOptions", () => {
  const sessionKey = new Uint8Array(32);

  test("a run that signs passes the pin beside the signer and session key", () => {
    expect(
      browserRunSigningOptions(HANDLE, sessionKey, IDENTITY.fingerprint),
    ).toEqual({
      signer: HANDLE,
      sessionKey,
      partnerFingerprint: IDENTITY.fingerprint,
    });
  });

  test("a run with no pin passes none", () => {
    expect(browserRunSigningOptions(HANDLE, sessionKey, undefined)).toEqual({
      signer: HANDLE,
      sessionKey,
    });
  });

  test("a run that signs nothing passes nothing, the pin included", () => {
    expect(
      browserRunSigningOptions(undefined, sessionKey, IDENTITY.fingerprint),
    ).toEqual({});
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
