/**
 * The pure half of a saved exchange's receipt setting
 * ({@link ./ManagedReceiptSetting.tsx}): what a choice saves, why it cannot be
 * saved, and what the page says about the partner's side of a change. No React,
 * no IndexedDB.
 *
 * The identity's certificate names this party, and the agreed terms fix that
 * name, so an identity for another name is refused with the words the invite
 * and accept screens use ({@link browserSigningProblem}).
 */

import { browserSigningProblem } from "@psi/browserSigning";
import { isConsoleBuild } from "@utils/clientConfig";
import { runnableManagedExchange } from "@psi/managed/managedExchangeRecord";

import type { BrowserSigningChoice } from "@psi/browserSigning";
import type { ManagedExchangeLocalEdits } from "@psi/managed/managedRecordLocalEdits";
import type { ManagedExchangeRecord } from "@psi/managed/managedExchangeRecord";

/** Whether the exchange's page shows the receipt setting: a record this app
 * runs over webrtc, on a build other than the console. */
export function showsReceiptSetting(record: ManagedExchangeRecord): boolean {
  return (
    runnableManagedExchange(record) &&
    !isConsoleBuild() &&
    record.exchangeFile.connection.channel === "webrtc"
  );
}

/** How a choice differs from what the exchange stores: no change, signing
 * turned on or off, or another identity in place of the stored one. */
export type ReceiptSettingChange = "none" | "turn-on" | "turn-off" | "switch";

/** How `choice` differs from the stored fingerprint `stored`, `undefined`
 * where the exchange signs nothing. A choice with signing on and no identity
 * picked yet changes nothing until one is. */
export function receiptSettingChange(
  stored: string | undefined,
  choice: BrowserSigningChoice,
): ReceiptSettingChange {
  if (choice.kind === "off") return stored === undefined ? "none" : "turn-off";
  const fingerprint = choice.identity?.fingerprint;
  if (fingerprint === undefined || fingerprint === stored) return "none";
  return stored === undefined ? "turn-on" : "switch";
}

/** What saving `choice` writes, or the sentence saying why it cannot be saved.
 * `partyName` is the name this party's agreed terms state. */
export function receiptSettingEdit(
  choice: BrowserSigningChoice,
  partyName: string,
):
  | { ok: true; edits: Pick<ManagedExchangeLocalEdits, "signingIdentity"> }
  | { ok: false; problem: string } {
  const problem = browserSigningProblem(choice, partyName);
  if (problem !== undefined) return { ok: false, problem };
  return {
    ok: true,
    edits: {
      signingIdentity:
        choice.kind === "on" && choice.identity !== undefined
          ? choice.identity.fingerprint
          : null,
    },
  };
}

/** What the page says about the partner's runs after a change, or `undefined`
 * where it changes nothing on their side worth saying. `side` is this party's:
 * only the inviter's invitation states its new fingerprint to the partner's
 * take. `partnerPinned` is whether the exchange holds the partner's
 * certificate fingerprint, which turning signing off keeps. A changed
 * certificate is otherwise trusted at the run it stops, never by a new
 * invitation, which leaves the pin as it is. */
export function receiptSettingPartnerNote(
  change: ReceiptSettingChange,
  side: "inviter" | "acceptor",
  partnerPinned: boolean,
): string | undefined {
  switch (change) {
    case "none":
      return undefined;
    case "turn-on":
      return partnerPinned
        ? "Your partner has to sign receipts for this exchange too: each run " +
            "stops if they do not. Runs check your partner's certificate " +
            "against the one recorded earlier and refuse any other. If your " +
            "partner has changed browsers or signing identity since, the " +
            "next run stops and shows both fingerprints: check the new one " +
            "with your partner, then trust it there."
        : "Your partner has to sign receipts for this exchange too: each run " +
            "stops if they do not. The first run accepts the certificate " +
            "your partner signs with, and later runs refuse any other.";
    case "turn-off":
      return (
        "Each run stops until your partner turns off receipts for this " +
        "exchange too."
      );
    case "switch":
      return (
        "Your partner's runs check the identity this exchange signed with " +
        "before, and refuse another. After saving, " +
        (side === "inviter"
          ? "re-invite your partner so their runs take the new one."
          : "your partner's next run stops and shows them the new " +
            "fingerprint: ask them to check it with you and trust it. Copy " +
            "yours with 'Copy fingerprint' under 'Signing identities' on " +
            "the home page.")
      );
  }
}

/** What the setting says where the identity the exchange signs with is not in
 * this browser, so no run can sign until it is loaded or another is chosen. */
export function signingIdentityNotHeldNote(fingerprint: string): string {
  return (
    "This exchange signs with the identity whose fingerprint is " +
    `${fingerprint}, and it is not in this browser, so its runs stop before ` +
    "connecting. Load that identity from its file, or choose another."
  );
}
