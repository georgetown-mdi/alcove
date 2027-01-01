import Peer from "peerjs";

import { inferMetadata } from "@alcove/linkage-terms/metadata";
import { releasableTermsRotation } from "@alcove/exchange/protocolSetup";
import { runExchange } from "@alcove/exchange/exchange";

import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";

import { authenticateExchange } from "@psi/authenticateExchange";
import { boundPeerSignaling } from "@psi/transport/signalingBounds";
import { browserPsiEngineFactory } from "@psi/workers/psiCryptoWorkerClient";
import { composeManagedExchangeFile } from "@psi/managed/managedRecordBuild";
import { listenAsInviter } from "@psi/transport/rendezvous";
import { loadWebPsiEngine } from "@psi/webPsiEngine";
import { openPeerMessageConnection } from "@psi/transport/peerMessageConnection";
import { prepareManagedRerunExchange } from "@psi/managed/managedPreparedExchange";
import { waitForIncomingConnection } from "@psi/transport/waitForConnection";

import type { MessageConnection } from "@alcove/connection/messageConnection";
import type { WebRTCEndpoint } from "@alcove/exchange-file/invitation";

/** The terms both parties of a recurring exchange with this partner hold. */
export const PARTNER_TERMS = getDefaultLinkageTerms(
  "County Health Dept",
  inferMetadata(["ssn", "first_name", "last_name", "date_of_birth"], []),
);

/** The one row the partner matches on, as an input file holds it. */
export const MATCHING_INPUT_CSV =
  "ssn,first_name,last_name,date_of_birth\n536221234,ADA,LOVELACE,01/01/1990\n";

/** A partner of a recurring exchange, in this page. */
export interface RecurringPartner {
  /**
   * Run as a party of the same exchange, resolving once it has read the whole
   * payload the other party sent. It then sends its own, or holds, so that the
   * other party's run stays past its send.
   */
  readThePayload: (
    sharedSecret: string,
    then: "answers" | "holds",
  ) => Promise<void>;
  /** Close every connection it opened. */
  close: () => void;
}

/** A partner that meets the other party at `endpoint`. Its peer connections
 * name no ICE server, so no STUN server is contacted: a loopback host candidate
 * connects the two parties. */
export function createRecurringPartner(
  endpoint: WebRTCEndpoint,
): RecurringPartner {
  const peers: Array<Peer> = [];
  const connections: Array<MessageConnection> = [];
  return {
    readThePayload: async (sharedSecret, then) => {
      const peer = await listenAsInviter(sharedSecret, endpoint, {
        peerFactory: (id, options) => {
          const built = boundPeerSignaling(
            new Peer(id, {
              ...options,
              config: { ...options.config, iceServers: [] },
            }),
          );
          peers.push(built);
          return built;
        },
      });
      const connection = await openPeerMessageConnection(
        await waitForIncomingConnection(peer),
      );
      connections.push(connection);
      const auth = await authenticateExchange(
        connection,
        "responder",
        sharedSecret,
      );
      const prepared = prepareManagedRerunExchange(
        composeManagedExchangeFile({
          connection: endpoint,
          linkageTerms: PARTNER_TERMS,
        }),
        [
          {
            ssn: "536221234",
            first_name: "ADA",
            last_name: "LOVELACE",
            date_of_birth: "01/01/1990",
          },
        ],
        ["ssn", "first_name", "last_name", "date_of_birth"],
      );
      const psiLibrary = await loadWebPsiEngine();
      await new Promise<void>((resolve, reject) => {
        runExchange(auth.connection, "responder", prepared, {
          psiLibrary,
          psiEngineFactory: browserPsiEngineFactory(),
          rotation: releasableTermsRotation({
            inputs: auth.nextSecretInputs,
            store: () => undefined,
          }),
          // The responder reads the other party's payload before it sends its
          // own.
          beforePayloadSend: () => {
            resolve();
            return then === "holds"
              ? new Promise<void>(() => undefined)
              : undefined;
          },
        }).catch(reject);
      });
    },
    close: () => {
      for (const connection of connections.splice(0))
        void connection.close().catch(() => undefined);
      for (const peer of peers.splice(0)) peer.destroy();
    },
  };
}
