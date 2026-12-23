// The webrtc connections whose STUN choice the web app's command-line export
// and the CLI's run must name alike, with the server each chooses. One set
// behind the `./testing` subpath, so the export's disclosure of the server a
// run asks for its public address and the run's own ICE list cannot drift: the
// web leg drives `stunExportLine`, the CLI leg drives `iceServersFromConnection`
// and `buildPeerConfiguration`, and each compares what it names to the
// `chosen` url below. The set holds the inputs and the expected answer only;
// each leg drives its own code.

import type { WebRTCConnectionConfig } from "../../config/connection.ts";

/** The connection fields that decide a run's STUN choice. */
export type StunChoiceConnection = Pick<
  WebRTCConnectionConfig,
  "stun" | "turn" | "invitationRelay" | "allowedRelays"
>;

/** @internal */
export interface StunChoiceCase {
  readonly connection: StunChoiceConnection;
  /** The `stun:` url a run asks for its public address, or null where it
   * falls back to the built-in default. */
  readonly chosen: string | null;
  /** Why the run chooses that, in one line; the parity tests' title. */
  readonly because: string;
}

// Hosts under a reserved documentation domain, never dialed. The urls are
// composed from them so no url literal here names a host.
const DOMAIN = "example.org";
const host = (name: string): string => `${name}.${DOMAIN}`;
const stun = (name: string, port = 3478): string =>
  `stun:${host(name)}:${port}`;
const turn = (name: string, suffix = ":3478"): string =>
  `turn:${host(name)}${suffix}`;

/**
 * @internal
 *
 * Every case is a connection whose own entries are TURN urls with no username
 * or credential, so a run presents the credential it mints.
 */
export const STUN_CHOICE_CASES: ReadonlyArray<StunChoiceCase> = [
  {
    connection: {},
    chosen: null,
    because: "no relay is listed, so the run keeps the built-in default",
  },
  {
    connection: { stun: [stun("own-one"), stun("own-two")] },
    chosen: stun("own-one"),
    because: "the first of the connection's own stun urls is chosen",
  },
  {
    connection: {
      stun: [stun("own")],
      invitationRelay: { stun: [stun("partner")] },
    },
    chosen: stun("own"),
    because: "the connection's own stun url comes before the invitation's",
  },
  {
    connection: {
      invitationRelay: { stun: [stun("partner-one"), stun("partner-two")] },
    },
    chosen: stun("partner-one"),
    because: "the first of the invitation's stun urls is chosen",
  },
  {
    connection: {
      stun: [stun("own")],
      turn: [{ url: turn("relay-own") }],
    },
    chosen: stun("own"),
    because: "a listed stun url is chosen over one a UDP turn url derives",
  },
  {
    connection: {
      turn: [{ url: turn("relay-own", "") }],
      invitationRelay: { turn: [turn("relay-partner")] },
    },
    chosen: stun("relay-own"),
    because:
      "the own UDP turn url comes before the invitation's, and a url with " +
      "no port derives port 3478",
  },
  {
    connection: {
      invitationRelay: { turn: [turn("relay-partner", ":3479")] },
    },
    chosen: stun("relay-partner", 3479),
    because: "the invitation's UDP turn url derives the stun url",
  },
  {
    connection: {
      turn: [
        { url: `turns:${host("relay-own")}:443?transport=tcp` },
        { url: turn("relay-second") },
      ],
    },
    chosen: null,
    because:
      "only the first turn url is kept, and a turns: url derives no stun url",
  },
  {
    connection: {
      turn: [{ url: turn("relay-own", ":3478?transport=tcp") }],
    },
    chosen: null,
    because: "a turn url over TCP derives no stun url",
  },
  {
    connection: {
      turn: [{ url: turn("relay-blocked") }, { url: turn("relay-allowed") }],
      allowedRelays: [host("relay-allowed")],
    },
    chosen: stun("relay-allowed"),
    because:
      "a turn url allowed_relays leaves out is skipped, so the next one derives",
  },
  {
    connection: {
      invitationRelay: { turn: [turn("relay-partner")] },
      allowedRelays: [host("other")],
    },
    chosen: null,
    because: "allowed_relays leaves out every turn url, so none derives",
  },
];
