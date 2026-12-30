import { isTurnProviderEntry } from "@alcove/connection-settings/connection";
import { TURN_PROVIDER_NAMES } from "@alcove/connection-settings/turnProviders";
import { ConnectionError, UsageError } from "@alcove/errors/errors";
import {
  failureCauseSentence,
  markFailureCause,
} from "@alcove/failure-causes/failureCause";
import { mintRunRelayCredential } from "@alcove/relay/relayCredential";
import {
  mintProviderTurnCredential,
  providerTurnEntryToMint,
  TURN_PROVIDER_MINT_HOSTS,
  turnProviderMintFailureCause,
} from "@alcove/relay/turnProvider";

import {
  DEFAULT_CHANNEL_OPEN_TIMEOUT_MS,
  FINAL_ATTEMPT_STRETCH,
  WEBRTC_ATTEMPT_MS,
  iceServersFromConnection,
  newAttemptClause,
} from "./weriftPeer";

import type { AttemptIceServers } from "./weriftPeer";
import type {
  TurnEntry,
  TurnProviderEntry,
  WebRTCConnectionConfig,
} from "@alcove/connection-settings/connection";
import type {
  MintedTurnServer,
  TurnProviderMintOutcome,
  TurnProviderTransport,
} from "@alcove/relay/turnProvider";

/**
 * The servers a run minted for the provider `turn` entry it uses
 * (docs/spec/RELAY_CREDENTIALS.md, "Provider-minted credentials").
 */
export interface ProviderTurnRun {
  /**
   * The connection with the minted servers, each with the minted
   * credential, in the minted entry's place, and every other provider entry
   * left out.
   */
  connection: WebRTCConnectionConfig;
  /** The minted servers, as {@link connection} lists them. */
  servers: MintedTurnServer[];
  /** The minted entry's provider, for the run's notices. */
  provider: TurnProviderEntry["provider"];
  /** When the minted credential expires. */
  expiresAt: Date;
  /** Mint the same entry again, as for a later connection attempt. */
  mintAgain: () => Promise<ProviderTurnRun>;
}

/**
 * The shortest lifetime a minted credential must have left for a connection
 * attempt to start with it: the longest an attempt runs, the last one
 * stretched and a channel-open budget after it. An attempt that would outlast
 * the credential starts with a newly minted one.
 */
export const PROVIDER_TURN_ATTEMPT_LIFETIME_MS =
  WEBRTC_ATTEMPT_MS * FINAL_ATTEMPT_STRETCH + DEFAULT_CHANNEL_OPEN_TIMEOUT_MS;

/**
 * The failure a mint that did not yield servers becomes, stating the
 * catalog's sentence for its cause (`turnProviderMintFailureCause`), whose
 * remedy the CLI's remedy map writes. A refusal of the token or key id is a
 * usage error, the operator's configuration to fix; any other outcome is a
 * transport failure. Built from the provider and the outcome alone, so it
 * holds no token and no text the provider sent. `timeoutMs` is the wait the
 * mint was sent under.
 *
 * @internal exported for testing
 */
export function providerTurnMintError(
  provider: TurnProviderEntry["provider"],
  outcome: Exclude<TurnProviderMintOutcome, { kind: "minted" }>,
  timeoutMs?: number,
): Error {
  const cause = turnProviderMintFailureCause(provider, outcome, timeoutMs);
  const message = failureCauseSentence(cause);
  return markFailureCause(
    cause.kind === "turn-key-refused"
      ? new UsageError(message)
      : new ConnectionError(message, "transport"),
    cause,
  );
}

/**
 * Mint the servers of the provider `turn` entry the run would use
 * (`providerTurnEntryToMint`), or return `undefined` when it uses none. No
 * other provider entry is minted. The token is read from the entry, already
 * resolved, and goes to the provider alone.
 *
 * @throws {UsageError | ConnectionError} {@link providerTurnMintError} when
 *   the mint does not yield servers.
 */
export async function mintProviderTurn(
  connection: WebRTCConnectionConfig,
  transport: TurnProviderTransport = {},
): Promise<ProviderTurnRun | undefined> {
  const entry = providerTurnEntryToMint(connection);
  if (entry === undefined) return undefined;
  return mintProviderEntry(connection, entry, transport);
}

async function mintProviderEntry(
  connection: WebRTCConnectionConfig,
  entry: TurnProviderEntry,
  transport: TurnProviderTransport,
): Promise<ProviderTurnRun> {
  const outcome = await mintProviderTurnCredential(entry, transport);
  if (outcome.kind !== "minted")
    throw providerTurnMintError(entry.provider, outcome, transport.timeoutMs);
  const turn = (connection.turn ?? []).flatMap((listed): TurnEntry[] =>
    listed === entry
      ? outcome.servers
      : isTurnProviderEntry(listed)
        ? []
        : [listed],
  );
  return {
    connection: { ...connection, turn },
    servers: outcome.servers,
    provider: entry.provider,
    expiresAt: outcome.expiresAt,
    mintAgain: () => mintProviderEntry(connection, entry, transport),
  };
}

/**
 * The line `relay check` states before it mints a provider entry's servers,
 * since the mint contacts the provider before the check's host statement.
 */
export function providerTurnMintStatement(
  provider: TurnProviderEntry["provider"],
): string {
  const name = TURN_PROVIDER_NAMES[provider];
  return (
    `This check first asks ${name} for a TURN credential at ` +
    `${TURN_PROVIDER_MINT_HOSTS[provider]}, as a run of this configuration ` +
    `does. ${name} learns this device's network address.`
  );
}

/**
 * The line a run prints when it holds minted provider credentials: the
 * provider and the expiry. The credential itself is
 * never printed.
 */
export function providerTurnNotice(run: ProviderTurnRun): string {
  return (
    `the ${TURN_PROVIDER_NAMES[run.provider]} TURN credential was ` +
    `minted for this run and expires at ${run.expiresAt.toISOString()}`
  );
}

/**
 * The ICE servers each connection attempt after the first dials with, for a
 * run whose `turn` lists a provider entry: the servers minted last, minted
 * again first when the attempt would outlast their credential
 * ({@link PROVIDER_TURN_ATTEMPT_LIFETIME_MS}). With `derivedFrom` set, the
 * run's derived credential is also minted as each attempt starts, as
 * `relayCredentialPerAttempt` mints it.
 */
export function providerTurnPerAttempt(
  run: ProviderTurnRun,
  derivedFrom: string | undefined,
  now: () => Date = () => new Date(),
): AttemptIceServers {
  let current = run;
  return async (reason) => {
    const startsAt = now();
    const outlasts =
      current.expiresAt.getTime() - startsAt.getTime() <
      PROVIDER_TURN_ATTEMPT_LIFETIME_MS;
    if (outlasts) current = await current.mintAgain();
    const derived =
      derivedFrom === undefined
        ? undefined
        : await mintRunRelayCredential(derivedFrom, startsAt);
    const name = TURN_PROVIDER_NAMES[current.provider];
    const minted =
      `${outlasts ? "a new" : "the"} ${name} TURN credential that expires ` +
      `at ${current.expiresAt.toISOString()}`;
    return {
      iceServers: iceServersFromConnection(current.connection, derived),
      notice:
        `${newAttemptClause(reason)} with ${minted}` +
        (derived === undefined
          ? ""
          : ` and a new relay credential that expires at ` +
            derived.expiresAt.toISOString()),
    };
  };
}
