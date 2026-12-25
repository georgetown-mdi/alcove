import { useEffect, useState } from "react";

import { Alert, Button, Group, Radio, Stack } from "@mantine/core";
import { useNavigate } from "@tanstack/react-router";

import {
  BROWSER_SIGNING_OFF,
  browserSigningFingerprint,
  browserSigningProblem,
} from "@psi/browserSigning";
import {
  NoticeAlert,
  PartnerPinKeptNote,
  SigningChangeAlert,
} from "@recurring/PartnerReinvite";
import {
  partnerReinviteStopLabel,
  takePartnerReinviteInView,
} from "@recurring/partnerReinviteModel";
import {
  savedExchangesForInvitation,
  takePartnerReinvite,
} from "@psi/managed/managedReinviteAcceptDriver";
import { ManagedRunHolderNote } from "@recurring/ManagedRunHolderNote";
import { PARTNER_REINVITE_HELD_BY_RUN_TEXT } from "@recurring/managedRunHolder";
import { partnerSignsWhereYouDoNot } from "@alcove/core/consent/partnerSigns";
import { stopWaitingManagedWindowRun } from "@psi/managed/managedWindowRuns";
import { useManagedRunInFlight } from "@recurring/useManagedRunInFlight";

import styles from "@styles/app.module.css";

import {
  ACCEPT_AS_NEW_EXCHANGE_LABEL,
  OPEN_SAVED_EXCHANGE_LABEL,
  SAVED_EXCHANGE_OFFER_TITLE,
  USE_FOR_SAVED_EXCHANGE_LABEL,
  chosenMatch,
  savedExchangeDescription,
  savedExchangeName,
  savedExchangeOfferChangeCancelled,
  savedExchangeOfferChosen,
  savedExchangeOfferKeepsPinNote,
  savedExchangeOfferRead,
  savedExchangeOfferTakeEnded,
  savedExchangeOfferTakeStarted,
  savedExchangeOfferText,
  savedExchangeTakenTitle,
} from "./savedExchangeOfferModel";
import { PartnerSignsOffer } from "./PartnerSignsOffer";
import { SAVED_EXCHANGE_OFFER_LINES } from "./partnerSignsOfferModel";
import { SignedReceiptCard } from "./SignedReceiptCard";
import { forgetAcceptedInvitation } from "./acceptedInvitation";

import type {
  SavedExchangeOfferChannel,
  SavedExchangeOfferState,
} from "./savedExchangeOfferModel";
import type { InvitationToken } from "@alcove/core/config/invitation";
import type { PendingSigningChange } from "@recurring/partnerReinviteModel";

/**
 * The accept page's offer to take an opened webrtc or sftp invitation into
 * a saved exchange whose terms it matches ({@link savedExchangesForInvitation}),
 * in place of accepting it as a new exchange. Renders nothing while the saved
 * exchanges are read, where none matches, or once the operator chooses to
 * accept a new exchange. The take is the saved-exchange page's
 * ({@link takePartnerReinvite}), with its
 * confirmation of a changed signing fingerprint. Once taken, the page
 * forgets the invitation and `onTaken` tells the accept screen to stop
 * offering the accept flow for it. `onOffered` tells it whether an exchange is
 * offered.
 */
export function SavedExchangeOffer({
  encoded,
  token,
  channel,
  onOffered,
  onTaken,
}: {
  encoded: string;
  token: InvitationToken;
  channel: SavedExchangeOfferChannel;
  onOffered: (offered: boolean) => void;
  onTaken: () => void;
}) {
  const navigate = useNavigate();
  const [state, setState] = useState<SavedExchangeOfferState>({
    kind: "reading",
  });

  useEffect(() => {
    let live = true;
    void savedExchangesForInvitation(token).then((matches) => {
      if (live) setState(savedExchangeOfferRead(matches));
    });
    return () => {
      live = false;
    };
  }, [token]);
  const isOffered = state.kind === "offered";
  useEffect(() => {
    onOffered(isOffered);
  }, [isOffered, onOffered]);

  if (state.kind === "reading" || state.kind === "none") return null;

  if (state.kind === "taken")
    return (
      <Alert
        role="status"
        color="success"
        title={savedExchangeTakenTitle(state.match)}
        mb="md"
      >
        <p>{state.message}</p>
        <Button
          mt="xs"
          variant="default"
          onClick={() =>
            void navigate({
              to: "/saved/$id",
              params: { id: state.match.id },
            })
          }
        >
          {OPEN_SAVED_EXCHANGE_LABEL}
        </Button>
      </Alert>
    );

  return (
    <OfferedSavedExchanges
      offered={state}
      encoded={encoded}
      token={token}
      channel={channel}
      setState={setState}
      onTaken={onTaken}
    />
  );
}

/** The offer while it is offered, which reads the run lock of the chosen
 * exchange: a run of it can hold the lock the take needs, in this window or
 * another. Where the partner signs and the chosen exchange does not, the take
 * waits for the signing key it then turns signing on with. */
function OfferedSavedExchanges({
  offered,
  encoded,
  token,
  channel,
  setState,
  onTaken,
}: {
  offered: Extract<SavedExchangeOfferState, { kind: "offered" }>;
  encoded: string;
  token: InvitationToken;
  channel: SavedExchangeOfferChannel;
  setState: (state: SavedExchangeOfferState) => void;
  onTaken: () => void;
}) {
  const {
    inFlight,
    holder,
    recheckLock,
    lockRefused: reportLockRefused,
  } = useManagedRunInFlight(offered.chosenId, false);
  const [signing, setSigning] = useState(BROWSER_SIGNING_OFF);
  const [makingKey, setMakingKey] = useState(false);
  const chosen = chosenMatch(offered);
  const mustTurnSigningOn =
    chosen !== undefined &&
    partnerSignsWhereYouDoNot(
      token.inviterSigningFingerprint,
      chosen.signs ? "certificate" : undefined,
    );
  const signingHeld =
    mustTurnSigningOn &&
    browserSigningProblem(signing, chosen.partyName, makingKey, true) !==
      undefined;

  const take = async (afterStop: boolean, confirmed?: PendingSigningChange) => {
    if (signingHeld) return;
    const signingIdentity = mustTurnSigningOn
      ? browserSigningFingerprint(signing)
      : undefined;
    setState(savedExchangeOfferTakeStarted(offered));
    const end = await takePartnerReinviteInView({
      take: (invitation, options) =>
        takePartnerReinvite(offered.chosenId, invitation, {
          ...options,
          ...(signingIdentity !== undefined ? { signingIdentity } : {}),
        }),
      view: offered.view,
      input: encoded,
      afterStop,
      confirmed,
    });
    const next = savedExchangeOfferTakeEnded(
      savedExchangeOfferTakeStarted(offered),
      end,
    );
    if (end.lockRefused) reportLockRefused();
    if (next.kind === "taken") {
      forgetAcceptedInvitation();
      onTaken();
    }
    setState(next);
  };
  const stopRunAndTake = () => {
    if (stopWaitingManagedWindowRun(offered.chosenId) !== "stopped") {
      void recheckLock();
      return;
    }
    void take(true, offered.view.pending);
  };
  const acceptAsNew = () => setState({ kind: "none" });

  return (
    <div className={styles.callout}>
      <h2 className={styles.eyebrow}>{SAVED_EXCHANGE_OFFER_TITLE}</h2>
      <p className={styles.small}>
        {savedExchangeOfferText(offered.matches, channel)}
      </p>
      <Stack gap="xs">
        {offered.matches.length > 1 && (
          <Radio.Group
            label="Saved exchange"
            value={offered.chosenId}
            onChange={(chosenId) => {
              setSigning(BROWSER_SIGNING_OFF);
              setState(savedExchangeOfferChosen(offered, chosenId));
            }}
          >
            {offered.matches.map((match) => (
              <Radio
                key={match.id}
                value={match.id}
                label={savedExchangeName(match)}
                description={savedExchangeDescription(match)}
                disabled={offered.busy}
                mt="xs"
              />
            ))}
          </Radio.Group>
        )}
        {mustTurnSigningOn && (
          <PartnerSignsOffer lines={SAVED_EXCHANGE_OFFER_LINES}>
            <SignedReceiptCard
              key={chosen.id}
              choice={signing}
              partyName={chosen.partyName}
              partyNameFixed
              startsOpen
              onMakingKey={setMakingKey}
              onChoice={setSigning}
            />
          </PartnerSignsOffer>
        )}
        <SigningChangeAlert
          pending={offered.view.pending}
          busy={offered.busy}
          confirmBlocked={inFlight || signingHeld}
          onConfirm={(change) => void take(false, change)}
          onCancel={() => setState(savedExchangeOfferChangeCancelled(offered))}
        />
        <NoticeAlert notice={offered.view.notice} onAcceptAsNew={acceptAsNew} />
        <PartnerPinKeptNote
          note={savedExchangeOfferKeepsPinNote(offered, token)}
        />
        <Group gap="xs">
          <Button
            onClick={() => void take(false)}
            loading={offered.busy}
            disabled={
              offered.view.pending !== undefined || inFlight || signingHeld
            }
          >
            {USE_FOR_SAVED_EXCHANGE_LABEL}
          </Button>
          <Button
            variant="default"
            onClick={acceptAsNew}
            disabled={offered.busy}
          >
            {ACCEPT_AS_NEW_EXCHANGE_LABEL}
          </Button>
        </Group>
        <ManagedRunHolderNote
          holder={signingHeld ? undefined : holder}
          text={PARTNER_REINVITE_HELD_BY_RUN_TEXT}
          stopLabel={partnerReinviteStopLabel(offered.view)}
          busy={offered.busy}
          onStop={stopRunAndTake}
        />
      </Stack>
    </div>
  );
}
