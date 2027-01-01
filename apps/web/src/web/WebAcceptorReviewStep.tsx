import { exchangeRelayCheckSubject } from "@psi/transport/exchangeRelayCheck";
import { ownRelayRead } from "@psi/transport/ownRelaySetting";

import {
  BROWSER_OFFER_LINES,
  OFFER_NOT_TAKEN_TEXT,
  SAVED_EXCHANGE_CHOICE_TEXT,
  browserHeldKeyNotice,
} from "@exchange/partnerSignsOfferModel";
import {
  LoadEarlierSigningKey,
  PartnerSignsOffer,
  SigningKeysHeld,
  TurnOnSignedReceipts,
} from "@exchange/PartnerSignsOffer";
import { ALLOWED_RELAYS_GUIDE_URL } from "@exchange/userGuide";
import { AcceptorReviewStep } from "@exchange/AcceptorReviewStep";
import { CLOUDFLARE_RELAY_NOT_CHECKED } from "@exchange/exchangeRelayCheckModel";

import { DefaultRelayNotice } from "./DefaultRelayNotice";
import { ExchangeConnectionSettings } from "./ExchangeConnectionSettings";
import { ExchangeRelayCheck } from "./ExchangeRelayCheck";
import { SavedExchangeOffer } from "./SavedExchangeOffer";
import { TURN_KEY_UNFINISHED_TEXT } from "./TurnProviderFields";

import type {
  ConnectionSettingsText,
  ExchangeConnectionErrors,
} from "@recurring/managedConnectionSettingsModel";
import type { AcceptorReviewStepProps } from "@exchange/AcceptorReviewStep";
import type { BrowserSigningChoice } from "@psi/browserSigning";
import type { HeldSigningKeys } from "@exchange/heldSigningKeys";
import type { OwnRelay } from "@psi/transport/ownRelaySetting";
import type { TurnKeyEntry } from "./ExchangeConnectionSettings";

/**
 * The web app's review step: {@link AcceptorReviewStep} with the offer to take
 * the invitation into a saved exchange, the Connection settings of a WebRTC run
 * in this tab, and the signing keys in this browser.
 */
export function WebAcceptorReviewStep({
  takenIntoSaved,
  onTakenIntoSaved,
  savedExchangeOffered,
  onSavedExchangeOffered,
  connectionSettings,
  partnerSigns,
  signedReceiptsOn,
  heldKeys,
  browserSigning,
  signingFixed,
  onBrowserSigning,
  onSignedReceipts,
  ...step
}: AcceptorReviewStepProps & {
  /** Whether the invitation was taken into a saved exchange on this step. */
  takenIntoSaved: boolean;
  onTakenIntoSaved: () => void;
  /** Whether a saved exchange is offered for this invitation, which holds back
   * the signed-receipts offer for a new one until the person chooses. */
  savedExchangeOffered: boolean;
  onSavedExchangeOffered: (offered: boolean) => void;
  /** The Connection settings, shown for a WebRTC run. */
  connectionSettings: {
    values: ConnectionSettingsText;
    errors: ExchangeConnectionErrors;
    /** The own relay and switch the fields name, or a launch took. */
    ownRelay: OwnRelay | undefined;
    switchedOn: boolean;
    /** Whether the fields are fixed on what a launch took. */
    fixed: boolean;
    /** Whether these fields and Allowed relays hold no refused value, so the
     * relays the run would use can be checked. */
    relaysReadable: boolean;
    /** Whether the person left a run to change them. */
    startsOpen: boolean;
    onChange: (change: Partial<ConnectionSettingsText>) => void;
    turnKey: TurnKeyEntry;
  };
  /** Whether this step offers signed receipts, since the partner signs them. */
  partnerSigns: boolean;
  signedReceiptsOn: boolean;
  /** The signing keys the step names in place of that offer. */
  heldKeys: HeldSigningKeys;
  browserSigning: BrowserSigningChoice;
  /** Whether a launch took the signing choice, which then no longer changes. */
  signingFixed: boolean;
  onBrowserSigning: (choice: BrowserSigningChoice) => void;
  onSignedReceipts: (on: boolean) => void;
}) {
  const { invitation, block, markedAllowedRelays } = step;
  const { ownRelay, switchedOn } = connectionSettings;
  const heldKeyNotice =
    heldKeys.kind === "browser"
      ? browserHeldKeyNotice(
          browserSigning.kind === "on" && browserSigning.identity !== undefined
            ? [browserSigning.identity]
            : heldKeys.identities,
        )
      : undefined;
  const signingHeldText =
    !partnerSigns || signedReceiptsOn
      ? undefined
      : savedExchangeOffered
        ? SAVED_EXCHANGE_CHOICE_TEXT
        : heldKeys.kind === "none"
          ? OFFER_NOT_TAKEN_TEXT
          : undefined;
  // A launch fixes the key's fields, and Start asks again for a token its run
  // cleared.
  const turnKeyUnfinished =
    !connectionSettings.fixed &&
    connectionSettings.errors.turnKey !== undefined;
  return (
    <AcceptorReviewStep
      {...step}
      taken={takenIntoSaved}
      allowedRelaysGuideUrl={ALLOWED_RELAYS_GUIDE_URL}
      heldText={
        signingHeldText ??
        (turnKeyUnfinished ? TURN_KEY_UNFINISHED_TEXT : undefined)
      }
      settings={
        <>
          {invitation.source === "decoded" &&
            (invitation.endpoint.channel === "webrtc" ||
              invitation.endpoint.channel === "sftp") && (
              <SavedExchangeOffer
                encoded={invitation.encoded}
                token={invitation.token}
                channel={invitation.endpoint.channel}
                onOffered={onSavedExchangeOffered}
                onTaken={onTakenIntoSaved}
              />
            )}
          {invitation.source === "decoded" &&
            !takenIntoSaved &&
            invitation.endpoint.channel === "webrtc" && (
              <>
                <ExchangeConnectionSettings
                  text={connectionSettings.values}
                  errors={connectionSettings.errors}
                  startsOpen={connectionSettings.startsOpen}
                  fixed={connectionSettings.fixed}
                  onChange={connectionSettings.onChange}
                  turnKey={connectionSettings.turnKey}
                />
                <DefaultRelayNotice
                  ownRelay={ownRelay}
                  switchedOn={switchedOn}
                  {...(invitation.endpoint.relay !== undefined && {
                    invitationRelay: invitation.endpoint.relay,
                  })}
                />
                {connectionSettings.relaysReadable && (
                  <ExchangeRelayCheck
                    subject={exchangeRelayCheckSubject(
                      invitation.token.sharedSecret,
                      invitation.endpoint.relay,
                      markedAllowedRelays,
                      {
                        readOwn: () => ownRelayRead(ownRelay),
                        switchedOn: () => switchedOn,
                      },
                    )}
                    {...(invitation.endpoint.relay !== undefined && {
                      invitationRelay: invitation.endpoint.relay,
                    })}
                    {...(ownRelay?.provider !== undefined && {
                      scope: CLOUDFLARE_RELAY_NOT_CHECKED,
                    })}
                  />
                )}
              </>
            )}
        </>
      }
      signingOffer={
        partnerSigns &&
        !savedExchangeOffered &&
        !takenIntoSaved &&
        block === undefined &&
        (heldKeyNotice !== undefined ? (
          <SigningKeysHeld notice={heldKeyNotice} />
        ) : (
          <PartnerSignsOffer lines={BROWSER_OFFER_LINES}>
            <TurnOnSignedReceipts
              on={signedReceiptsOn}
              fixed={signingFixed}
              onChange={onSignedReceipts}
            />
            {browserSigning.kind === "on" && !signingFixed && (
              <LoadEarlierSigningKey
                chosen={browserSigning.identity}
                onLoaded={(identity) =>
                  onBrowserSigning({ kind: "on", identity })
                }
              />
            )}
          </PartnerSignsOffer>
        ))
      }
    />
  );
}
