/**
 * The browser's minting of a TURN credential from the relay provider's TURN
 * key an exchange's own relay names, through @alcove/relay's
 * `mintProviderTurnCredential`, so the browser and the command line send the
 * same request: the lifetime set on every call, and only `turns:` urls on the
 * provider's own host kept, port 443 first (docs/spec/RELAY_CREDENTIALS.md,
 * "Provider-minted credentials"). The token is passed in and goes to the
 * provider alone; no outcome or error here holds it.
 */

import {
  CLOUDFLARE_TURN_HOST,
  mintProviderTurnCredential,
  providerTurnEntryToMint,
  turnProviderMintFailureCause,
} from "@alcove/relay/turnProvider";
import {
  failureCauseOf,
  failureCauseSentence,
  markFailureCause,
} from "@alcove/failure-causes/failureCause";
import { TURN_PROVIDER_NAMES } from "@alcove/connection-settings/turnProviders";

import type {
  MintedTurnServer,
  TurnProviderMintOutcome,
  TurnProviderTransport,
} from "@alcove/relay/turnProvider";
import type { OwnRelayProvider } from "./ownRelaySetting";
import type { RunRelayPlan } from "./runRelayPlan";
import type { TURN_KEY_REFUSED_STATUSES } from "@alcove/connection-settings/turnProviders";

/** Where an exchange's provider TURN key is set, as a failure names it. */
const PROVIDER_PAGE = "under Connection settings on this exchange's page";
const PROVIDER_SETTING = `${PROVIDER_PAGE}, then run it again`;

/** The Connection settings field holding an exchange's provider TURN key id. */
export const TURN_PROVIDER_KEY_ID_LABEL = "Cloudflare TURN key id";

/** The Connection settings field holding that TURN key's API token. */
export const TURN_PROVIDER_TOKEN_LABEL = "Cloudflare TURN key API token";

/** Visible ASCII with no space: the characters an API token sent as a bearer
 * holds, as the command line requires of one it reads. */
const SENDABLE_API_TOKEN = /^[\x21-\x7E]+$/;

/** The longest API token the Connection settings accept, in characters. */
export const MAX_TURN_PROVIDER_TOKEN_LENGTH = 1024;

/** Why a typed API token cannot be saved, or `undefined` where it can. The
 * text is trimmed first. */
export function turnProviderTokenProblem(text: string): string | undefined {
  const token = text.trim();
  if (token === "") return "Enter the API token of this TURN key.";
  if (token.length > MAX_TURN_PROVIDER_TOKEN_LENGTH)
    return `An API token is at most ${MAX_TURN_PROVIDER_TOKEN_LENGTH} characters.`;
  if (!SENDABLE_API_TOKEN.test(token))
    return "An API token has no spaces, line breaks or non-ASCII characters.";
  return undefined;
}

/**
 * Why a run's mint yielded no servers:
 *
 * - `"no-token"` -- this browser holds no API token for the key.
 * - `"key-refused"` -- the provider answered 401, 403 or 404, refusing the
 *   token or the key id.
 * - `"not-issued"` -- any other answer, no answer, or one listing no usable
 *   server.
 *
 * The first two fail the same way until the setting changes.
 */
export type ProviderTurnMintFailure = "no-token" | "key-refused" | "not-issued";

/**
 * A run's mint that did not yield servers: which provider, why, and the
 * status it answered where it answered one. Built from the provider and the
 * outcome alone, so it holds no token.
 */
export class ProviderTurnMintError extends Error {
  /** The provider of the TURN key the run minted from. */
  readonly provider: OwnRelayProvider["provider"];
  readonly failure: ProviderTurnMintFailure;
  constructor(
    provider: OwnRelayProvider["provider"],
    message: string,
    failure: ProviderTurnMintFailure,
  ) {
    super(message);
    this.name = "ProviderTurnMintError";
    this.provider = provider;
    this.failure = failure;
  }
  /** False where no token is saved or the provider refused the token or key
   * id: running again fails the same way. */
  get retryable(): boolean {
    return this.failure === "not-issued";
  }
}

/**
 * Why a TURN key stops every run until its setting changes: this browser holds
 * no API token for it, or the status with which the provider refused the token
 * or key id. It holds neither of the two.
 */
export interface TurnKeyFailure {
  provider: OwnRelayProvider["provider"];
  reason: "no-token" | (typeof TURN_KEY_REFUSED_STATUSES)[number];
}

/** The {@link TurnKeyFailure} of a run's mint, or `undefined` where running
 * again can succeed. */
export function turnKeyFailureOf(
  error: ProviderTurnMintError,
): TurnKeyFailure | undefined {
  const { provider } = error;
  if (error.failure === "no-token") return { provider, reason: "no-token" };
  const cause = failureCauseOf(error);
  return cause?.kind === "turn-key-refused"
    ? { provider, reason: cause.status }
    : undefined;
}

/** A {@link TurnKeyFailure} as each place that reports it states it. */
export interface TurnKeyFailureText {
  cause: string;
  step: string;
  notification: { step: string };
  /** The saved-exchanges list's shorter wording. */
  row: { problem: string; step: string };
}

/**
 * The wording of a run a TURN key stopped. `run` is `"live"` for the alert
 * over the run that just stopped, and `"recorded"` for a run read back from
 * the record, which may no longer describe what this browser holds.
 */
export function turnKeyFailureText(
  { provider, reason }: TurnKeyFailure,
  run: "live" | "recorded",
): TurnKeyFailureText {
  const name = TURN_PROVIDER_NAMES[provider];
  if (reason === "no-token")
    return {
      cause:
        `This browser ${run === "live" ? "has" : "had"} no API token saved ` +
        `for this exchange's ${name} TURN key.`,
      step: `Enter it ${PROVIDER_SETTING}.`,
      notification: { step: `Open this app and enter it ${PROVIDER_PAGE}.` },
      row: {
        problem: `no API token was saved for the exchange's ${name} TURN key`,
        step: "enter it under Connection settings",
      },
    };
  const deleted = reason === 404;
  const lead = deleted ? "The key may have been deleted. " : "";
  const fields = deleted
    ? `the "${TURN_PROVIDER_KEY_ID_LABEL}"`
    : `the "${TURN_PROVIDER_KEY_ID_LABEL}" and the ` +
      `"${TURN_PROVIDER_TOKEN_LABEL}"`;
  return {
    cause: failureCauseSentence({
      kind: "turn-key-refused",
      provider,
      status: reason,
    }),
    step: `${lead}Check ${fields} ${PROVIDER_SETTING}.`,
    notification: {
      step: `${lead}Open this app and check ${fields} ${PROVIDER_PAGE}.`,
    },
    row: deleted
      ? {
          problem: `${name} refused the exchange's TURN key, which may have been deleted`,
          step: "check its key id under Connection settings",
        }
      : {
          problem: `${name} refused the exchange's TURN key id or API token`,
          step: "check both under Connection settings",
        },
  };
}

/**
 * The failure of a run whose mint did not yield servers, stating the
 * catalog's sentence for its cause (`turnProviderMintFailureCause`), whose
 * remedy `webFailureRemedy.ts` writes; or of a run that has no token saved to
 * mint with, which states its own step. `timeoutMs` is the wait the mint was
 * sent under.
 */
export function providerTurnMintError(
  provider: OwnRelayProvider["provider"],
  outcome:
    Exclude<TurnProviderMintOutcome, { kind: "minted" }> | { kind: "no-token" },
  timeoutMs?: number,
): ProviderTurnMintError {
  if (outcome.kind === "no-token") {
    const { cause: missing, step } = turnKeyFailureText(
      { provider, reason: "no-token" },
      "live",
    );
    return new ProviderTurnMintError(
      provider,
      `${missing} ${step}`,
      "no-token",
    );
  }
  const cause = turnProviderMintFailureCause(provider, outcome, timeoutMs);
  return markFailureCause(
    new ProviderTurnMintError(
      provider,
      failureCauseSentence(cause),
      cause.kind === "turn-key-refused" ? "key-refused" : "not-issued",
    ),
    cause,
  );
}

/** The servers a run minted, and when their credential expires. */
export interface MintedProviderTurn {
  provider: OwnRelayProvider["provider"];
  servers: ReadonlyArray<MintedTurnServer>;
  expiresAt: Date;
}

function providerEntryToMint(
  provider: OwnRelayProvider,
  apiToken: string,
  allowedRelays: ReadonlyArray<string> | undefined,
) {
  return providerTurnEntryToMint({
    turn: [{ ...provider, apiToken }],
    ...(allowedRelays !== undefined && { allowedRelays: [...allowedRelays] }),
  });
}

/** Whether a run mints from `provider`'s TURN key: false where
 * `allowedRelays` leave the provider's TURN host out, as @alcove/relay's
 * `providerTurnEntryToMint` judges it. */
export function providerTurnMintsUnder(
  provider: OwnRelayProvider,
  allowedRelays: ReadonlyArray<string> | undefined,
): boolean {
  return providerEntryToMint(provider, "", allowedRelays) !== undefined;
}

/** Whether a run under `settings` needs a TURN key's API token: its own relay
 * names a key, and its allowed relays keep that key's TURN host
 * ({@link providerTurnMintsUnder}). Every place that asks for the token of a
 * one-off run reads this. */
export function runNeedsTurnToken(
  settings:
    | {
        ownRelay?: { provider?: OwnRelayProvider };
        allowedRelays?: ReadonlyArray<string>;
      }
    | undefined,
): boolean {
  const provider = settings?.ownRelay?.provider;
  return (
    provider !== undefined &&
    providerTurnMintsUnder(provider, settings?.allowedRelays)
  );
}

/**
 * Refuse a run that would mint from `provider`'s TURN key with no API token
 * saved, before it contacts anything.
 *
 * @throws {ProviderTurnMintError} where `allowedRelays` keep the provider's
 *   TURN host and `apiToken` is undefined.
 */
export function assertProviderTurnTokenSaved(
  provider: OwnRelayProvider,
  apiToken: string | undefined,
  allowedRelays: ReadonlyArray<string> | undefined,
): void {
  if (apiToken === undefined && providerTurnMintsUnder(provider, allowedRelays))
    throw providerTurnMintError(provider.provider, { kind: "no-token" });
}

/**
 * Mint the servers of `provider`'s TURN key with `apiToken`, or return
 * `undefined` where `allowedRelays` leave the provider's TURN host out
 * ({@link providerTurnMintsUnder}); nothing is then contacted.
 *
 * @throws {ProviderTurnMintError} where no token is given, or the mint does
 *   not yield servers.
 */
export async function mintOwnRelayProviderTurn(
  provider: OwnRelayProvider,
  apiToken: string | undefined,
  allowedRelays: ReadonlyArray<string> | undefined,
  transport: TurnProviderTransport = {},
): Promise<MintedProviderTurn | undefined> {
  assertProviderTurnTokenSaved(provider, apiToken, allowedRelays);
  const entry = providerEntryToMint(provider, apiToken ?? "", allowedRelays);
  if (entry === undefined) return undefined;
  const outcome = await mintProviderTurnCredential(entry, transport);
  if (outcome.kind !== "minted")
    throw providerTurnMintError(
      provider.provider,
      outcome,
      transport.timeoutMs,
    );
  return {
    provider: provider.provider,
    servers: outcome.servers,
    expiresAt: outcome.expiresAt,
  };
}

/** The run notice of a mint: the provider and the expiry in local time,
 * never the credential. */
export function providerTurnNotice(minted: MintedProviderTurn): string {
  const expires = minted.expiresAt.toLocaleString(undefined, {
    timeZoneName: "short",
  });
  return (
    `the ${TURN_PROVIDER_NAMES[minted.provider]} TURN credential was ` +
    `issued for this run and expires at ${expires}`
  );
}

/** What the allowed-relays notice of a run adds where the allowed relays
 * leave out the host of the exchange's provider TURN key, so the run does
 * not mint from it. */
export function providerTurnLeftOutNotice(provider: OwnRelayProvider): string {
  return (
    `This exchange's ${TURN_PROVIDER_NAMES[provider.provider]} TURN key is ` +
    `not used, because they leave out ${CLOUDFLARE_TURN_HOST}.`
  );
}

/** The provider TURN key a run mints from, and how it reads the key's token. */
export interface RunProviderTurn {
  provider: OwnRelayProvider;
  /** The key's API token, read as the run mints; undefined where none is
   * held. */
  readToken: () => string | undefined | Promise<string | undefined>;
  /** How the mint is sent; `@alcove/relay`'s default when unset. */
  transport?: TurnProviderTransport;
  /** The run's own signal, which ends the mint. */
  signal?: AbortSignal;
}

/**
 * The relay plan `plan` makes, whose relay also lists the servers minted from
 * `providerTurn`'s key. The mint comes before `plan` enrolls at any relay, and
 * its expiry is shown through `onRunNotice`. Where `allowedRelays` leave the
 * provider's TURN host out, nothing is minted and `plan` is given the sentence
 * the allowed-relays notice adds ({@link providerTurnLeftOutNotice}).
 *
 * @throws {ProviderTurnMintError} where no token is held or the mint does not
 *   yield servers; the reason of `providerTurn.signal` where that aborts
 *   before or during the mint.
 */
export async function relayPlanWithProviderTurn(
  providerTurn: RunProviderTurn | undefined,
  allowedRelays: ReadonlyArray<string> | undefined,
  onRunNotice: ((message: string) => void) | undefined,
  plan: (providerTurnLeftOut: string | undefined) => Promise<RunRelayPlan>,
): Promise<RunRelayPlan> {
  if (providerTurn === undefined) return plan(undefined);
  const { provider, readToken, transport, signal } = providerTurn;
  const token = await readToken();
  signal?.throwIfAborted();
  const minted = await mintOwnRelayProviderTurn(
    provider,
    token,
    allowedRelays,
    { ...transport, ...(signal !== undefined && { signal }) },
  );
  if (minted === undefined) return plan(providerTurnLeftOutNotice(provider));
  onRunNotice?.(providerTurnNotice(minted));
  const planned = await plan(undefined);
  return {
    ...planned,
    relay: {
      ...(planned.relay ?? { turn: [], stun: [] }),
      minted: minted.servers,
    },
  };
}

/**
 * The ICE servers of minted TURN servers, in their order: one entry per
 * username and credential, holding every url issued with them.
 */
export function mintedTurnIceServers(
  servers: ReadonlyArray<MintedTurnServer>,
): Array<RTCIceServer> {
  const entries: Array<RTCIceServer & { urls: Array<string> }> = [];
  for (const { url, username, credential } of servers) {
    const same = entries.find(
      (entry) => entry.username === username && entry.credential === credential,
    );
    if (same !== undefined) same.urls.push(url);
    else entries.push({ urls: [url], username, credential });
  }
  return entries;
}
