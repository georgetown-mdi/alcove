import { describe, expect, test } from "vitest";

import {
  receiptSettingChange,
  receiptSettingEdit,
  receiptSettingPartnerNote,
  signingIdentityNotHeldNote,
} from "@recurring/managedReceiptSettingModel";
import { BROWSER_SIGNING_OFF } from "@psi/browserSigning";

import type { BrowserSigningIdentity } from "@psi/signingIdentityStore";
import type { SigningKeyHandle } from "@alcove/core/records/signingIdentity";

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
  test("a switched identity reaches the partner in the inviter's re-invite, and otherwise in their trust at the next run", () => {
    expect(receiptSettingPartnerNote("switch", "inviter", true)).toContain(
      "After saving, re-invite your partner so their runs take the new one.",
    );
    expect(receiptSettingPartnerNote("switch", "acceptor", true)).toContain(
      "After saving, your partner's next run stops and shows them the new " +
        "fingerprint: ask them to check it with you and trust it. Copy yours " +
        "with 'Copy fingerprint' under 'Signing identities' on the home " +
        "page.",
    );
    expect(receiptSettingPartnerNote("switch", "acceptor", true)).not.toMatch(
      /invit/,
    );
  });

  test("turning signing on with no certificate on file says the first run accepts one", () => {
    expect(receiptSettingPartnerNote("turn-on", "inviter", false)).toBe(
      "Your partner has to sign receipts for this exchange too: each run " +
        "stops if they do not. The first run accepts the certificate your " +
        "partner signs with, and later runs refuse any other.",
    );
  });

  test("turning signing on again checks the certificate recorded earlier, and a changed one is trusted at the run it stops", () => {
    for (const side of ["inviter", "acceptor"] as const)
      expect(receiptSettingPartnerNote("turn-on", side, true)).toBe(
        "Your partner has to sign receipts for this exchange too: each run " +
          "stops if they do not. Runs check your partner's certificate " +
          "against the one recorded earlier and refuse any other. If your " +
          "partner has changed browsers or signing identity since, the next " +
          "run stops and shows both fingerprints: check the new one with " +
          "your partner, then trust it there.",
      );
  });

  test("turning signing off asks the partner to match it, and says nothing of their certificate", () => {
    for (const partnerPinned of [true, false])
      expect(
        receiptSettingPartnerNote("turn-off", "acceptor", partnerPinned),
      ).toBe(
        "Each run stops until your partner turns off receipts for this " +
          "exchange too.",
      );
    expect(receiptSettingPartnerNote("none", "inviter", true)).toBeUndefined();
  });

  test("an identity this browser does not hold is named by its fingerprint", () => {
    expect(signingIdentityNotHeldNote(OWN)).toContain(OWN);
    expect(signingIdentityNotHeldNote(OWN)).toContain(
      "its runs stop before connecting",
    );
  });
});
