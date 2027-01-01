import Peer from "peerjs";

import { inferMetadata } from "@alcove/linkage-terms/metadata";
import { releasableTermsRotation } from "@alcove/exchange/protocolSetup";
import { runExchange } from "@alcove/exchange/exchange";

import { getDefaultLinkageTerms } from "@alcove/standardization/builtInLinkageTerms";

import { dialAsAcceptor, listenAsInviter } from "@psi/transport/rendezvous";
import { authenticateExchange } from "@psi/authenticateExchange";
import { boundPeerSignaling } from "@psi/transport/signalingBounds";
import { browserPsiEngineFactory } from "@psi/workers/psiCryptoWorkerClient";
import { composeManagedExchangeFile } from "@psi/managed/managedRecordBuild";
import { loadWebPsiEngine } from "@psi/webPsiEngine";
import { openPeerMessageConnection } from "@psi/transport/peerMessageConnection";
import { prepareManagedRerunExchange } from "@psi/managed/managedPreparedExchange";
import { waitForIncomingConnection } from "@psi/transport/waitForConnection";

import type { PeerOptions } from "peerjs";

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

/** What a partner that only listened to the key exchange was sent. */
export interface KeyExchangeHeard {
  /** Whether the other party's channel opened. */
  opened: boolean;
  /** Every message that arrived on it. */
  messages: Array<unknown>;
  /** Settles once the key exchange ended, whichever way. */
  ended: Promise<void>;
}

/** A partner of a recurring exchange, in this page. */
export interface RecurringPartner {
  /**
   * Run as a party of the same exchange, resolving once it has completed.
   * `beforeSending` is awaited once the partner has read the whole payload the
   * other party sent and before it sends its own.
   */
  run: (
    sharedSecret: string,
    beforeSending?: () => void | Promise<void>,
  ) => Promise<void>;
  /**
   * Run as the accepting party that sends its terms first, so that where they
   * differ from the other party's, the other party is the one to answer.
   */
  sendTermsFirst: (sharedSecret: string) => Promise<void>;
  /**
   * Run as a party of the same exchange, resolving once it has read the whole
   * payload the other party sent. It then sends its own, or holds, so that the
   * other party's run stays past its send.
   */
  readThePayload: (
    sharedSecret: string,
    then: "answers" | "holds",
  ) => Promise<void>;
  /** Meet the other party as the inviter or the acceptor, take part in the key
   * exchange alone, and keep what arrives. */
  hearKeyExchange: (
    sharedSecret: string,
    as: "inviter" | "acceptor",
  ) => KeyExchangeHeard;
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
  const peerFactory = (id: string, options: PeerOptions): Peer => {
    const built = boundPeerSignaling(
      new Peer(id, {
        ...options,
        config: { ...options.config, iceServers: [] },
      }),
    );
    peers.push(built);
    return built;
  };
  const listen = async (sharedSecret: string): Promise<MessageConnection> => {
    const peer = await listenAsInviter(sharedSecret, endpoint, { peerFactory });
    const connection = await openPeerMessageConnection(
      await waitForIncomingConnection(peer),
    );
    connections.push(connection);
    return connection;
  };
  const dial = async (sharedSecret: string): Promise<MessageConnection> => {
    const [, channel] = await dialAsAcceptor(sharedSecret, endpoint, {
      peerFactory,
    });
    const connection = await openPeerMessageConnection(channel);
    connections.push(connection);
    return connection;
  };
  const runAs = async (
    role: "initiator" | "responder",
    sharedSecret: string,
    beforeSending?: () => void | Promise<void>,
  ): Promise<void> => {
    const auth = await authenticateExchange(
      await (role === "responder" ? listen : dial)(sharedSecret),
      role,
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
    await runExchange(auth.connection, role, prepared, {
      psiLibrary: await loadWebPsiEngine(),
      psiEngineFactory: browserPsiEngineFactory(),
      rotation: releasableTermsRotation({
        inputs: auth.nextSecretInputs,
        store: () => undefined,
      }),
      // The responder reads the other party's payload before it sends its own.
      beforePayloadSend: () => beforeSending?.(),
    });
  };
  const run: RecurringPartner["run"] = (sharedSecret, beforeSending) =>
    runAs("responder", sharedSecret, beforeSending);
  return {
    run,
    sendTermsFirst: (sharedSecret) => runAs("initiator", sharedSecret),
    readThePayload: (sharedSecret, then) =>
      new Promise((resolve, reject) => {
        run(sharedSecret, () => {
          resolve();
          return then === "holds"
            ? new Promise<void>(() => undefined)
            : undefined;
        }).catch(reject);
      }),
    hearKeyExchange: (sharedSecret, as) => {
      const heard: KeyExchangeHeard = {
        opened: false,
        messages: [],
        ended: Promise.resolve(),
      };
      heard.ended = (async () => {
        const connection = await (as === "inviter" ? listen : dial)(
          sharedSecret,
        );
        heard.opened = true;
        await authenticateExchange(
          {
            send: (data) => connection.send(data),
            receive: async (timeoutMs) => {
              const message = await connection.receive(timeoutMs);
              heard.messages.push(message);
              return message;
            },
            close: () => connection.close(),
          },
          as === "inviter" ? "responder" : "initiator",
          sharedSecret,
        );
      })().catch(() => undefined);
      return heard;
    },
    close: () => {
      for (const connection of connections.splice(0))
        void connection.close().catch(() => undefined);
      for (const peer of peers.splice(0)) peer.destroy();
    },
  };
}
