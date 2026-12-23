// The `./websocket-relay` entry point of @alcove/core: what the WebSocket relay
// (packages/websocket-relay) takes from core, without the library behind the
// main entry point.
//
// The relay listens on the internet, so its runtime closure is the set of
// packages an advisory can force a redeploy of it over. Every name below
// resolves without any package core declares, and the relay's own source
// imports from core through this entry alone
// (packages/websocket-relay/test/coreReach.test.ts measures the built entry and
// holds the relay's source to it). The runner the relay runs on
// (@alcove/websocket-service/standaloneRunner) takes the line escape from
// `./untrusted-text`, which reaches no package either
// (scripts/broker-core-reach.test.mjs). A name belongs here only when the
// relay's own source uses it, or it reads the close-code table the relay and
// both clients share (the redial answer included).

export {
  WebSocketRelayCloseCode,
  webSocketRelayCloseName,
  webSocketRelayRedialsOn,
} from "./websocketRelayCloseCodes.ts";
export type { WebSocketRelayCloseName } from "./websocketRelayCloseCodes.ts";
export {
  checkWebSocketRelayProof,
  deriveWebSocketRelayProofKey,
  parseWebSocketRelayProof,
  WebSocketRelayProofRefusedError,
} from "./websocketRelayProof.ts";
export type { WebSocketRelayProof } from "./websocketRelayProof.ts";
export { EXCHANGE_ID_PATTERN } from "./relayRegistrarProof.ts";
export { RENDEZVOUS_ROLES } from "./rendezvousRoles.ts";
export type { RendezvousRole } from "./rendezvousRoles.ts";
export { parseBoundedJson } from "./utils/boundedJson.ts";
