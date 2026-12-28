import { useEffect, useState } from "react";

import { NativeSelect } from "@mantine/core";

import {
  BROWSER_SIGNING_OFF,
  browserSigningFingerprint,
  browserSigningProblem,
} from "@psi/browserSigning";
import {
  PARTNER_SIGNS,
  partnerSignsWhereYouDoNot,
} from "@alcove/core/consent/partnerSigns";
import { fingerprintStart } from "@psi/signingIdentityStore";

import {
  PartnerSignsOffer,
  SigningKeysHeld,
} from "@exchange/PartnerSignsOffer";
import {
  SAVED_EXCHANGE_OFFER_LINES,
  savedExchangeHeldKeyNotice,
} from "@exchange/partnerSignsOfferModel";
import { browserHeldKeys } from "@exchange/heldSigningKeys";

import { SignedReceiptCard } from "./SignedReceiptCard";

import type { BrowserSigningIdentity } from "@psi/signingIdentityStore";
import type { ReactNode } from "react";
import type { ReceiptSettingPlace } from "@exchange/partnerSignsOfferModel";

/**
 * The offer of signed receipts for an invitation a saved exchange is about to
 * take, where its partner signs and the exchange does not: the signing key
 * chosen in it, which the take turns signing on with in its one write. Where
 * this browser has a key under the exchange's name, that key is named and
 * nothing is asked, unless there are several to choose among.
 */
export function useSavedExchangeSigning({
  exchangeId,
  partyName,
  signs,
  partnerFingerprint,
  receiptSetting,
}: {
  exchangeId: string;
  /** The name the exchange's terms give this party. */
  partyName: string;
  /** The exchange signs its receipts already. */
  signs: boolean;
  /** The signing fingerprint the invitation states for its inviter. */
  partnerFingerprint: string | undefined;
  /** Where the person finds the exchange's receipt setting. */
  receiptSetting: ReceiptSettingPlace;
}): {
  /** The offer, or null where there is none to make. */
  offer: ReactNode;
  /** The keys are being read, or the offer waits for one, and the take with
   * it. */
  held: boolean;
  /** What the take adds to the options of `takePartnerReinvite`. */
  takeOptions: { signingIdentity?: string };
  /** Forget the choice, for another exchange. */
  reset: () => void;
} {
  const [choice, setChoice] = useState(BROWSER_SIGNING_OFF);
  const [makingKey, setMakingKey] = useState(false);
  // Undefined until this browser's keys are read.
  const [heldKeys, setHeldKeys] = useState<Array<BrowserSigningIdentity>>();
  const [picked, setPicked] = useState("");
  const reset = () => {
    setChoice(BROWSER_SIGNING_OFF);
    setPicked("");
  };
  const offered = partnerSignsWhereYouDoNot(
    partnerFingerprint,
    signs ? "certificate" : undefined,
  );
  useEffect(() => {
    if (!offered) return;
    let live = true;
    void browserHeldKeys().then((keys) => {
      if (live) setHeldKeys(keys);
    });
    return () => {
      live = false;
    };
  }, [offered, exchangeId]);
  if (!offered) return { offer: null, held: false, takeOptions: {}, reset };
  if (heldKeys === undefined)
    return {
      offer: <PartnerSignsOffer lines={[PARTNER_SIGNS]} />,
      held: true,
      takeOptions: {},
      reset,
    };
  const own = heldKeys.filter(({ name }) => name === partyName);
  if (own.length > 0) {
    const signer = own.length === 1 ? own[0].fingerprint : picked;
    return {
      offer: (
        <SigningKeysHeld
          notice={savedExchangeHeldKeyNotice(own, receiptSetting)}
        >
          {own.length > 1 && (
            <NativeSelect
              label="Sign as"
              value={picked}
              data={[
                { value: "", label: "Choose a signing key", disabled: true },
                ...own.map(({ name, fingerprint }) => ({
                  value: fingerprint,
                  label: `${name} (${fingerprintStart(fingerprint)})`,
                })),
              ]}
              onChange={(event) => setPicked(event.currentTarget.value)}
            />
          )}
        </SigningKeysHeld>
      ),
      held: signer === "",
      takeOptions: signer === "" ? {} : { signingIdentity: signer },
      reset,
    };
  }
  const signingIdentity = browserSigningFingerprint(choice);
  return {
    offer: (
      <PartnerSignsOffer lines={SAVED_EXCHANGE_OFFER_LINES}>
        <SignedReceiptCard
          key={exchangeId}
          choice={choice}
          partyName={partyName}
          partyNameFixed
          startsOpen
          onMakingKey={setMakingKey}
          onChoice={setChoice}
        />
      </PartnerSignsOffer>
    ),
    held:
      browserSigningProblem(choice, partyName, makingKey, true) !== undefined,
    takeOptions: signingIdentity !== undefined ? { signingIdentity } : {},
    reset,
  };
}
