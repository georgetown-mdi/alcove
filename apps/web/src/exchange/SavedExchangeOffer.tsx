import { useEffect, useState } from "react";

import { Alert, Button, Group, Radio, Stack } from "@mantine/core";
import { useNavigate } from "@tanstack/react-router";

import { NoticeAlert, SigningChangeAlert } from "@recurring/PartnerReinvite";
import {
  savedExchangesForInvitation,
  takePartnerReinvite,
} from "@psi/managed/managedReinviteAcceptDriver";
import { takePartnerReinviteInView } from "@recurring/partnerReinviteModel";

import styles from "@styles/app.module.css";

import {
  ACCEPT_AS_NEW_EXCHANGE_LABEL,
  OPEN_SAVED_EXCHANGE_LABEL,
  SAVED_EXCHANGE_OFFER_TITLE,
  USE_FOR_SAVED_EXCHANGE_LABEL,
  savedExchangeDescription,
  savedExchangeName,
  savedExchangeOfferChangeCancelled,
  savedExchangeOfferChosen,
  savedExchangeOfferRead,
  savedExchangeOfferTakeEnded,
  savedExchangeOfferTakeStarted,
  savedExchangeOfferText,
  savedExchangeTakenTitle,
} from "./savedExchangeOfferModel";
import { forgetAcceptedInvitation } from "./acceptedInvitation";

import type { InvitationToken } from "@alcove/core";
import type { PendingSigningChange } from "@recurring/partnerReinviteModel";
import type { SavedExchangeOfferState } from "./savedExchangeOfferModel";

/**
 * The accept page's offer to take an opened webrtc invitation into a saved
 * exchange whose terms it matches ({@link savedExchangesForInvitation}), in
 * place of accepting it as a new exchange. Renders nothing while the saved
 * exchanges are read, where none matches, or once the operator chooses to
 * accept a new exchange. The take is the saved-exchange page's
 * ({@link takePartnerReinvite}), with its confirmation of a changed signing
 * fingerprint. Once taken, the page forgets the invitation and `onTaken`
 * tells the accept screen to stop offering the accept flow for it.
 */
export function SavedExchangeOffer({
  encoded,
  token,
  onTaken,
}: {
  encoded: string;
  token: InvitationToken;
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

  const offered = state;
  const take = async (confirmed?: PendingSigningChange) => {
    setState(savedExchangeOfferTakeStarted(offered));
    const end = await takePartnerReinviteInView({
      take: (invitation, options) =>
        takePartnerReinvite(offered.chosenId, invitation, options),
      view: offered.view,
      input: encoded,
      afterStop: false,
      confirmed,
    });
    const next = savedExchangeOfferTakeEnded(
      savedExchangeOfferTakeStarted(offered),
      end,
    );
    if (next.kind === "taken") {
      forgetAcceptedInvitation();
      onTaken();
    }
    setState(next);
  };
  const acceptAsNew = () => setState({ kind: "none" });

  return (
    <div className={styles.callout}>
      <h2 className={styles.eyebrow}>{SAVED_EXCHANGE_OFFER_TITLE}</h2>
      <p className={styles.small}>{savedExchangeOfferText(offered.matches)}</p>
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
          confirmBlocked={false}
          onConfirm={(change) => void take(change)}
          onCancel={() => setState(savedExchangeOfferChangeCancelled(offered))}
        />
        <NoticeAlert notice={offered.view.notice} onAcceptAsNew={acceptAsNew} />
        <Group gap="xs">
          <Button
            onClick={() => void take()}
            loading={offered.busy}
            disabled={offered.view.pending !== undefined}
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
      </Stack>
    </div>
  );
}
