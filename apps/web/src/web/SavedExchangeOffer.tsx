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
import { BusyButton } from "@components/BusyButton";
import { ManagedRunHolderNote } from "@recurring/ManagedRunHolderNote";
import { PARTNER_REINVITE_HELD_BY_RUN_TEXT } from "@recurring/managedRunHolder";
import { stopWaitingManagedWindowRun } from "@psi/managed/managedWindowRuns";
import { useManagedRunInFlight } from "@recurring/useManagedRunInFlight";

import styles from "@styles/app.module.css";

import { forgetAcceptedInvitation } from "@exchange/acceptedInvitation";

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
import { useSavedExchangeSigning } from "./savedExchangeSigning";

import type {
  SavedExchangeOfferChannel,
  SavedExchangeOfferState,
} from "./savedExchangeOfferModel";
import type { InvitationToken } from "@alcove/exchange-file/invitation";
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
  const chosen = chosenMatch(offered);
  const signing = useSavedExchangeSigning({
    exchangeId: offered.chosenId,
    partyName: chosen?.partyName ?? "",
    signs: chosen?.signs === true,
    partnerFingerprint:
      chosen === undefined ? undefined : token.inviterSigningFingerprint,
    receiptSetting: "exchange-page",
  });

  const take = async (afterStop: boolean, confirmed?: PendingSigningChange) => {
    if (signing.held) return;
    setState(savedExchangeOfferTakeStarted(offered));
    const end = await takePartnerReinviteInView({
      take: (invitation, options) =>
        takePartnerReinvite(offered.chosenId, invitation, {
          ...options,
          ...signing.takeOptions,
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
      forgetAcceptedInvitation(encoded);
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
              signing.reset();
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
        {signing.offer}
        <SigningChangeAlert
          pending={offered.view.pending}
          busy={offered.busy}
          confirmBlocked={inFlight || signing.held}
          onConfirm={(change) => void take(false, change)}
          onCancel={() => setState(savedExchangeOfferChangeCancelled(offered))}
        />
        <NoticeAlert notice={offered.view.notice} onAcceptAsNew={acceptAsNew} />
        <PartnerPinKeptNote
          note={savedExchangeOfferKeepsPinNote(offered, token)}
        />
        <Group gap="xs">
          <BusyButton
            onClick={() => void take(false)}
            busy={offered.busy}
            disabled={
              offered.view.pending !== undefined || inFlight || signing.held
            }
          >
            {USE_FOR_SAVED_EXCHANGE_LABEL}
          </BusyButton>
          <Button
            variant="default"
            onClick={acceptAsNew}
            disabled={offered.busy}
          >
            {ACCEPT_AS_NEW_EXCHANGE_LABEL}
          </Button>
        </Group>
        <ManagedRunHolderNote
          holder={signing.held ? undefined : holder}
          text={PARTNER_REINVITE_HELD_BY_RUN_TEXT}
          stopLabel={partnerReinviteStopLabel(offered.view)}
          busy={offered.busy}
          onStop={stopRunAndTake}
        />
      </Stack>
    </div>
  );
}
