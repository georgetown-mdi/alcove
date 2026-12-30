import { z } from "zod";

import {
  MAX_RELAY_LOCATOR_URLS,
  MAX_RELAY_LOCATOR_URL_LENGTH,
  RelayRegistrarSchema,
  TurnUrlSchema,
  webSocketRelayUrlSchema,
} from "@alcove/connection-settings/connection";
import { TURN_PROVIDERS } from "@alcove/connection-settings/turnProviders";
import { maxCodeUnits } from "@alcove/document-schema/maxCodeUnits";
import { relayLocatorFromOwnRelay } from "@alcove/exchange-file/invitation";

import type {
  RelayLocator,
  RelayRegistrar,
  TurnProviderEntry,
} from "@alcove/connection-settings/connection";

/**
 * The relay the console's own invitations name: TURN urls, each written into
 * the run's `alcove.yaml` as a `connection.turn` entry with no username or
 * credential, so the run mints its credential from the shared secret, a
 * WebSocket relay url, written as `connection.websocket_relay`, and the
 * registrar that relay keeps the exchange's relay key at, where it runs one.
 * Contract: docs/spec/SERVER_JOB_CONNECTIONS.md, "The coordination server".
 */
export interface JobOwnRelay {
  /** Non-empty when present; absent where the relay is a WebSocket relay
   * alone. */
  turn?: Array<string>;
  /** The `wss://` url of a WebSocket relay. */
  websocket?: string;
  /** Only beside a `turn` url, as @alcove/connection-settings's `relay_registrar` rule requires. */
  relayRegistrar?: RelayRegistrar;
}

/** How the refusal of an `ownRelay` the console's rules refuse begins, so the
 * browser shows it on the relay fields rather than on the address. */
export const OWN_RELAY_REFUSED_PREFIX = "The relay is refused: ";

const turnUrls = z
  .array(TurnUrlSchema.check(maxCodeUnits(MAX_RELAY_LOCATOR_URL_LENGTH)))
  .max(MAX_RELAY_LOCATOR_URLS, {
    message: `the relay names more than ${MAX_RELAY_LOCATOR_URLS} turn urls`,
  });

/** {@link JobOwnRelay}'s validator: @alcove/connection-settings's `turn` url rule under the bounds
 * of an invitation's relay, its `websocket_relay` rule, and its
 * registrar rule, which also holds a registrar to a `turn` url. An entry is a
 * url and nothing else, so no credential is representable. */
export const jobOwnRelaySchema: z.ZodType<JobOwnRelay> = z
  .strictObject(
    {
      turn: turnUrls
        .min(1, { message: "the relay names no turn url" })
        .optional(),
      websocket: webSocketRelayUrlSchema(
        "the relay's websocket url",
      ).optional(),
      relayRegistrar: RelayRegistrarSchema.optional(),
    },
    {
      error: (issue) =>
        issue.code === "unrecognized_keys"
          ? `the relay has no ${issue.keys.length === 1 ? "key" : "keys"} ` +
            `${issue.keys.join(", ")}; it holds only turn urls, a websocket ` +
            "url, and a registrar"
          : undefined,
    },
  )
  .refine(
    (relay) => relay.turn !== undefined || relay.websocket !== undefined,
    { message: "the relay names no turn or websocket url" },
  )
  .refine(
    (relay) => relay.relayRegistrar === undefined || relay.turn !== undefined,
    {
      message:
        "the relay's registrar registers the key its turn urls mint their " +
        "credential from, so it requires a turn url",
    },
  );

/** An entry with an account to remove: its place among those entries of the
 * projection's `ownRelay.turn`, counted from 0, and the url or provider the
 * projection states there, which the save holds the file to. */
export type JobRemovedRelayAccount = { place: number } & (
  { url: string } | { provider: TurnProviderEntry["provider"] }
);

const accountPlace = z.number().int().nonnegative();
const removedRelayAccountSchema: z.ZodType<JobRemovedRelayAccount> = z.union([
  z.strictObject({ place: accountPlace, url: TurnUrlSchema }),
  z.strictObject({ place: accountPlace, provider: z.enum(TURN_PROVIDERS) }),
]);

/**
 * The change of an opened webrtc configuration's own relays a save writes
 * into it. A part is present only where the operator changed it, and `null`
 * removes its setting. No part of it can hold a credential. Contract:
 * docs/spec/SERVER_JOB_CONFIGURATION.md, "The relays of an opened
 * configuration".
 */
export interface JobOpenedRelayEdit {
  turn?: {
    /** The url of each `connection.turn` entry with no account, in order. */
    urls: Array<string>;
    removedAccounts: Array<JobRemovedRelayAccount>;
  };
  websocket?: string | null;
  relayRegistrar?: RelayRegistrar | null;
}

/** {@link JobOpenedRelayEdit}'s validator, each value under the rule
 * {@link jobOwnRelaySchema} holds it to. The save refuses a registrar the file
 * would hold beside no url-only `turn` entry. */
export const jobOpenedRelayEditSchema: z.ZodType<JobOpenedRelayEdit> =
  z.strictObject({
    turn: z
      .strictObject({
        urls: turnUrls,
        removedAccounts: z.array(removedRelayAccountSchema),
      })
      .optional(),
    websocket: webSocketRelayUrlSchema("the relay's websocket url")
      .nullable()
      .optional(),
    relayRegistrar: RelayRegistrarSchema.nullable().optional(),
  });

/**
 * The relay locator an invitation the console creates names for `relay`, as
 * `alcove invite` names a configuration's own relay: its TURN urls, its
 * WebSocket relay url, and beside that url the registrar's exchange id, which
 * the relay holds the key under. The registrar's address is this party's own
 * and is not named.
 */
export function ownRelayInvitationLocator(
  relay: JobOwnRelay | undefined,
): RelayLocator | undefined {
  if (relay === undefined) return undefined;
  return relayLocatorFromOwnRelay({
    turn: relay.turn,
    websocket: relay.websocket,
    websocketExchangeId: relay.relayRegistrar?.exchangeId,
  });
}

/**
 * The coordination server a console webrtc job dials, as `GET` and `PUT
 * /api/jobs/webrtc` report it. Nothing in it is a credential. Contract:
 * docs/spec/SERVER_JOB_CONNECTIONS.md, "The coordination server".
 */
export interface SignalingServerProjection {
  host: string;
  /** Absent for the scheme's default port. */
  port?: number;
  /** The server's mount, ending in `/`. */
  path: string;
  /** Whether the run dials it over `wss:`. */
  secure: boolean;
  /** The web app whose published file named the server, when the operator
   * gave the web app's address rather than the server's. */
  webAppOrigin?: string;
  /** The relay an accepted invitation names, which only an acceptor's run
   * uses. */
  invitationRelay?: RelayLocator;
  /** The relay set for this console's own invitations, which only an
   * inviter's run uses. */
  ownRelay?: JobOwnRelay;
  /** Advisories about the address, each shown to the operator as written. */
  warnings: Array<string>;
}
