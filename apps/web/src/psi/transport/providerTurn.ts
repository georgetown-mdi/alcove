/**
 * The browser's minting of a TURN credential from the relay provider's TURN
 * key an exchange's own relay names, through core's
 * `mintProviderTurnCredential`, so the browser and the command line send the
 * same request: the lifetime set on every call, and only `turns:` urls on the
 * provider's own host kept, port 443 first (docs/spec/RELAY_CREDENTIALS.md,
 * "Provider-minted credentials"). The token is passed in and goes to the
 * provider alone; no outcome or error here holds it.
 */

import {
  CLOUDFLARE_TURN_HOST,
  TURN_PROVIDER_NAMES,
  TURN_PROVIDER_REQUEST_TIMEOUT_MS,
  mintProviderTurnCredential,
  providerTurnEntryToMint,
} from "@alcove/core";

import type {
  MintedTurnServer,
  TurnProviderMintOutcome,
  TurnProviderTransport,
} from "@alcove/core";
import type { OwnRelayProvider } from "./ownRelaySetting";

/** Where an exchange's provider TURN key is set, as a failure names it. */
const PROVIDER_SETTING =
  "under Connection settings on this exchange's page, then run it again";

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
 * The failure of a run whose mint did not yield servers, or that has no
 * token saved to mint with: what happened, naming the provider and any
 * status it answered, and what to do.
 */
export function providerTurnMintError(
  provider: OwnRelayProvider["provider"],
  outcome:
    Exclude<TurnProviderMintOutcome, { kind: "minted" }> | { kind: "no-token" },
): ProviderTurnMintError {
  const name = TURN_PROVIDER_NAMES[provider];
  const notMinted = `${name} did not issue a TURN credential for this run`;
  switch (outcome.kind) {
    case "no-token":
      return new ProviderTurnMintError(
        provider,
        `This browser has no API token saved for this exchange's ${name} ` +
          `TURN key. Enter it ${PROVIDER_SETTING}.`,
        "no-token",
      );
    case "refused": {
      const answered = `${notMinted}: it answered HTTP ${outcome.status}.`;
      if (
        outcome.status === 401 ||
        outcome.status === 403 ||
        outcome.status === 404
      )
        return new ProviderTurnMintError(
          provider,
          `${answered} It refused the TURN key id or its API token. Check ` +
            `both ${PROVIDER_SETTING}.`,
          "key-refused",
        );
      return new ProviderTurnMintError(
        provider,
        `${answered} Run the exchange again later.`,
        "not-issued",
      );
    }
    case "unreachable":
      return new ProviderTurnMintError(
        provider,
        outcome.reason === "timeout"
          ? `${notMinted}: it did not answer within ` +
              `${TURN_PROVIDER_REQUEST_TIMEOUT_MS / 1000} seconds. Check ` +
              "this computer's network connection, then run it again."
          : `${notMinted}: it could not be reached. Check this computer's ` +
              "network connection, then run it again.",
        "not-issued",
      );
    case "malformed":
      return new ProviderTurnMintError(
        provider,
        `${notMinted}: its answer listed no TURN server this app can use. ` +
          "Run the exchange again later.",
        "not-issued",
      );
  }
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
 * `allowedRelays` leave the provider's TURN host out, as core's
 * `providerTurnEntryToMint` judges it. */
export function providerTurnMintsUnder(
  provider: OwnRelayProvider,
  allowedRelays: ReadonlyArray<string> | undefined,
): boolean {
  return providerEntryToMint(provider, "", allowedRelays) !== undefined;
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
    throw providerTurnMintError(provider.provider, outcome);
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
