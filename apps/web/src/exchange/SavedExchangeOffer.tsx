import { useEffect, useState } from "react";

import { Alert, Button, Group, Radio, Stack } from "@mantine/core";
import { useNavigate } from "@tanstack/react-router";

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
import { stopWaitingManagedWindowRun } from "@psi/managed/managedWindowRuns";
import { useManagedRunInFlight } from "@recurring/useManagedRunInFlight";

import styles from "@styles/app.module.css";

import {
  ACCEPT_AS_NEW_EXCHANGE_LABEL,
  OPEN_SAVED_EXCHANGE_LABEL,
  SAVED_EXCHANGE_COMPROMISE_REASON,
  SAVED_EXCHANGE_OFFER_TITLE,
  USE_FOR_SAVED_EXCHANGE_LABEL,
  savedExchangeDescription,
  savedExchangeName,
  savedExchangeOfferChangeCancelled,
  savedExchangeOfferChosen,
  savedExchangeOfferKeepsPinNote,
  savedExchangeOfferRead,
  savedExchangeOfferTakeEnded,
  savedExchangeOfferTakeStarted,
  savedExchangeOfferText,
  savedExchangeOfferWithheld,
  savedExchangeTakenTitle,
} from "./savedExchangeOfferModel";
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
 * accept a new exchange. A saved exchange with a standing compromise
 * response is listed with why it takes nothing, and the take is withheld
 * while it is chosen, as its own page withholds a pasted invitation. The take
 * is the saved-exchange page's ({@link takePartnerReinvite}), with its
 * confirmation of a changed signing fingerprint. Once taken, the page
 * forgets the invitation and `onTaken` tells the accept screen to stop
 * offering the accept flow for it.
 */
export function SavedExchangeOffer({
  encoded,
  token,
  channel,
  onTaken,
}: {
  encoded: string;
  token: InvitationToken;
  channel: SavedExchangeOfferChannel;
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
 * another. */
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
  const withheld = savedExchangeOfferWithheld(offered);
  const {
    inFlight,
    holder,
    recheckLock,
    lockRefused: reportLockRefused,
  } = useManagedRunInFlight(offered.chosenId, false);

  const take = async (afterStop: boolean, confirmed?: PendingSigningChange) => {
    setState(savedExchangeOfferTakeStarted(offered));
    const end = await takePartnerReinviteInView({
      take: (invitation, options) =>
        takePartnerReinvite(offered.chosenId, invitation, options),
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
            onChange={(chosenId) =>
              setState(savedExchangeOfferChosen(offered, chosenId))
            }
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
        <SigningChangeAlert
          pending={offered.view.pending}
          busy={offered.busy}
          confirmBlocked={inFlight || withheld}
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
              offered.view.pending !== undefined || inFlight || withheld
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
        {withheld ? (
          <p className={styles.small}>{SAVED_EXCHANGE_COMPROMISE_REASON}</p>
        ) : (
          <ManagedRunHolderNote
            holder={holder}
            text={PARTNER_REINVITE_HELD_BY_RUN_TEXT}
            stopLabel={partnerReinviteStopLabel(offered.view)}
            busy={offered.busy}
            onStop={stopRunAndTake}
          />
        )}
      </Stack>
    </div>
  );
}
