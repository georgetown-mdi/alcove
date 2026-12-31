import { deriveAcceptedLinkageTerms } from "@alcove/standardization/acceptedLinkageTerms";

import {
  depositOffer,
  webrtcLocatorFromEndpoint,
} from "@exchange/manageOfferModel";
import { sftpSignInMethod } from "@exchange/sftpSignIn";
import { turnTokenSave } from "@exchange/oneOffTurnKey";

import {
  acceptorSampleInUse,
  launchedDefaultRelayOn,
} from "./webAcceptorScreenModel";
import { ManageExchangeOffer } from "./ManageExchangeOffer";

import type {
  DepositedConnection,
  ManageOfferChoices,
} from "@exchange/manageOfferModel";
import type {
  WebAcceptorScreenAction,
  WebAcceptorScreenState,
} from "./webAcceptorScreenModel";
import type { Dispatch } from "react";
import type { HostedSftpRunState } from "@exchange/hostedSftpRun";
import type { WebAcceptorExchange } from "./useWebAcceptorExchange";

/**
 * The offer to save a finished accept as a recurring exchange. It is for a run
 * in this tab, over the invitation's webrtc endpoint or over SFTP through a
 * relay, and is skippable: leaving it untouched keeps the exchange one-off. It
 * appears once the exchange completes and holds the secret it rotated to. A
 * sample run is excluded, as on the inviter's side.
 */
export function AcceptorSaveOffer({
  state,
  dispatch,
  exchange: { failure, outputs, rotatedSecret },
  hostedSftp,
  turnToken,
}: {
  state: WebAcceptorScreenState;
  dispatch: Dispatch<WebAcceptorScreenAction>;
  exchange: WebAcceptorExchange;
  /** The SFTP connection the run signed in over, which the saved exchange
   * keeps, and what it signed in with, which it can keep. */
  hostedSftp: Pick<
    HostedSftpRunState,
    "run" | "signedIn" | "signedInWith" | "dropSignIn"
  >;
  /** The API token typed for the exchange's TURN key. */
  turnToken: string;
}) {
  const {
    committedCsvDelimiter,
    committedName,
    decode,
    launched,
    manageOffer,
  } = state;

  // Deposit a managed-exchange record for this exchange as the acceptor: this
  // party's perspective of the terms, its authored metadata and standardization,
  // and the secret the completed run rotated to, so the same partnership can run
  // again later. The connection composes from the INVITATION's endpoint, since
  // the acceptor's rendezvous is the inviter's signaling location, not this
  // browser's. expectedPartnerDeduplicate persists the token's declared
  // `deduplicate` so a managed re-run fails closed on a diverging partner (see
  // docs/spec/MANAGED_EXCHANGE_RECORD.md). Declining is simply not pressing
  // Manage.
  async function manageExchange(choices: ManageOfferChoices) {
    // A run in this browser rotated the secret, so the invitation is one this
    // browser decoded.
    if (
      decode.status !== "ready" ||
      decode.invitation.source !== "decoded" ||
      launched === undefined ||
      rotatedSecret === undefined
    )
      return;
    const { token: invitationToken, endpoint } = decode.invitation;
    // An SFTP exchange keeps the connection its run signed in over and the
    // relay it dialed; it uses no relay server and no own relay.
    let carried: DepositedConnection;
    if (endpoint.channel === "webrtc")
      carried = {
        connection: webrtcLocatorFromEndpoint(endpoint),
        allowedRelays: launched.allowedRelays,
        ...(launched.ownRelay !== undefined
          ? { ownRelay: launched.ownRelay }
          : {}),
        defaultRelayOn: launchedDefaultRelayOn(state, launched),
      };
    else if (
      endpoint.channel === "sftp" &&
      hostedSftp.run !== undefined &&
      hostedSftp.signedIn !== undefined
    )
      carried = {
        connection: hostedSftp.signedIn,
        sftpRelayUrl: hostedSftp.run.relayUrl,
        allowedRelays: undefined,
      };
    else return;
    await depositOffer(
      {
        runSettings: launched,
        typedToken: turnToken,
        signedInWith: hostedSftp.signedInWith,
        invitation: invitationToken,
        metadata: launched.edits.metadata,
        compose: () => ({
          documentParts: {
            side: "acceptor",
            linkageTerms: deriveAcceptedLinkageTerms(
              invitationToken.linkageTerms,
              committedName,
              launched.deduplicate,
            ),
            metadata: launched.edits.metadata,
            standardization: launched.edits.standardization,
            ...(launched.edits.allowedBlankColumns !== undefined
              ? { allowedBlankColumns: launched.edits.allowedBlankColumns }
              : {}),
            expectedPartnerDeduplicate:
              invitationToken.linkageTerms.deduplicate,
            ...(committedCsvDelimiter !== undefined
              ? { csvDelimiter: committedCsvDelimiter }
              : {}),
          },
          ...carried,
        }),
        rotatedSecret,
        choices,
        receipt: outputs?.receipt,
      },
      dispatch,
    );
  }

  if (
    decode.status !== "ready" ||
    acceptorSampleInUse(state) ||
    launched === undefined ||
    outputs === undefined ||
    rotatedSecret === undefined ||
    failure !== undefined
  )
    return null;
  const { channel } = decode.invitation.endpoint;
  if (
    channel !== "webrtc" &&
    (channel !== "sftp" || hostedSftp.signedIn === undefined)
  )
    return null;
  return (
    <ManageExchangeOffer
      status={manageOffer.status}
      refusal={manageOffer.refusal}
      sftp={channel === "sftp"}
      signedInWith={
        hostedSftp.signedInWith && sftpSignInMethod(hostedSftp.signedInWith)
      }
      signInSaved={manageOffer.signInSaved}
      onStoreUnavailable={hostedSftp.dropSignIn}
      turnToken={manageOffer.turnToken ?? turnTokenSave(launched, turnToken)}
      signs={outputs.receipt !== undefined}
      onManage={(choices) => void manageExchange(choices)}
    />
  );
}
