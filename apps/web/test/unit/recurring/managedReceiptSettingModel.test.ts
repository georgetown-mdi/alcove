import { describe, expect, test } from "vitest";

import {
  receiptSettingChange,
  receiptSettingEdit,
  receiptSettingPartnerNote,
  signingIdentityNotHeldNote,
} from "@recurring/managedReceiptSettingModel";
import { BROWSER_SIGNING_OFF } from "@psi/browserSigning";

import type { BrowserSigningIdentity } from "@psi/signingIdentityStore";
import type { SigningKeyHandle } from "@alcove/core";

const OWN = `${"S".repeat(42)}A`;
const OTHER = `${"O".repeat(42)}A`;

function identity(
  fingerprint: string,
  name = "Riverbend County",
): BrowserSigningIdentity {
  return {
    fingerprint,
    name,
    handle: {} as unknown as SigningKeyHandle,
  };
}

describe("what a saved exchange's receipt setting saves", () => {
  test("turns signing on with the chosen identity, and off", () => {
    expect(
      receiptSettingEdit(
        { kind: "on", identity: identity(OWN) },
        "Riverbend County",
      ),
    ).toEqual({ ok: true, edits: { signingIdentity: OWN } });
    expect(receiptSettingEdit(BROWSER_SIGNING_OFF, "Riverbend County")).toEqual(
      { ok: true, edits: { signingIdentity: null } },
    );
  });

  test("refuses an identity for another name, in the invite and accept screens' words", () => {
    expect(
      receiptSettingEdit(
        { kind: "on", identity: identity(OTHER, "State Agency") },
        "Riverbend County",
      ),
    ).toEqual({
      ok: false,
      problem:
        'A different name needs a new identity: this one signs as "State Agency".',
    });
  });

  test("refuses signing turned on with no identity chosen", () => {
    expect(
      receiptSettingEdit({ kind: "on", identity: undefined }, "Riverbend"),
    ).toMatchObject({ ok: false });
  });
});

describe("how a choice differs from the stored setting", () => {
  test.each([
    [undefined, BROWSER_SIGNING_OFF, "none"],
    [OWN, BROWSER_SIGNING_OFF, "turn-off"],
    [undefined, { kind: "on", identity: identity(OWN) }, "turn-on"],
    [OWN, { kind: "on", identity: identity(OWN) }, "none"],
    [OWN, { kind: "on", identity: identity(OTHER) }, "switch"],
    [OWN, { kind: "on", identity: undefined }, "none"],
    [undefined, { kind: "on", identity: undefined }, "none"],
  ] as const)("stored %s, chosen %o: %s", (stored, choice, change) => {
    expect(receiptSettingChange(stored, choice)).toBe(change);
  });
});

describe("what the setting says of the partner's side", () => {
  test("a switched identity needs a re-invite, which only the inviter sends", () => {
    expect(receiptSettingPartnerNote("switch", "inviter")).toContain(
      "After saving, re-invite your partner so their runs take the new one.",
    );
    expect(receiptSettingPartnerNote("switch", "acceptor")).toContain(
      "After saving, ask your partner to re-invite you",
    );
  });

  test("turning signing on or off asks the partner to match it, and says what becomes of their certificate", () => {
    expect(receiptSettingPartnerNote("turn-on", "inviter")).toBe(
      "Your partner has to sign receipts for this exchange too: each run " +
        "stops if they do not. The first run accepts the certificate your " +
        "partner signs with, and later runs refuse any other.",
    );
    expect(receiptSettingPartnerNote("turn-off", "acceptor")).toBe(
      "Each run stops until your partner turns off receipts for this " +
        "exchange too. This also forgets the certificate your partner " +
        "signs with.",
    );
    expect(receiptSettingPartnerNote("none", "inviter")).toBeUndefined();
  });

  test("an identity this browser does not hold is named by its fingerprint", () => {
    expect(signingIdentityNotHeldNote(OWN)).toContain(OWN);
    expect(signingIdentityNotHeldNote(OWN)).toContain(
      "its runs stop before connecting",
    );
  });
});
