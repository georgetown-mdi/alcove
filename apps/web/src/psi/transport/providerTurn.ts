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
 * A run's mint that did not yield servers: which provider, the status it
 * answered where it answered one, and whether running again can change the
 * outcome. Built from the provider and the outcome alone, so it holds no
 * token.
 */
export class ProviderTurnMintError extends Error {
  /** The provider of the TURN key the run minted from. */
  readonly provider: OwnRelayProvider["provider"];
  /** False where the token or key id is what the provider refused, or no
   * token is saved: the same run fails until the setting changes. */
  readonly retryable: boolean;
  constructor(
    provider: OwnRelayProvider["provider"],
    message: string,
    retryable: boolean,
  ) {
    super(message);
    this.name = "ProviderTurnMintError";
    this.provider = provider;
    this.retryable = retryable;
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
        false,
      );
    case "refused": {
      const answered = `${notMinted}: it answered HTTP ${outcome.status}.`;
      if (outcome.status === 401 || outcome.status === 403)
        return new ProviderTurnMintError(
          provider,
          `${answered} Check the TURN key's API token ${PROVIDER_SETTING}.`,
          false,
        );
      if (outcome.status === 404)
        return new ProviderTurnMintError(
          provider,
          `${answered} Check that the TURN key id names a key in your ` +
            `${name} account ${PROVIDER_SETTING}.`,
          false,
        );
      return new ProviderTurnMintError(
        provider,
        `${answered} Run the exchange again later.`,
        true,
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
        true,
      );
    case "malformed":
      return new ProviderTurnMintError(
        provider,
        `${notMinted}: its answer listed no TURN server this app can use. ` +
          "Run the exchange again later.",
        true,
      );
  }
}

/** The servers a run minted, and when their credential expires. */
export interface MintedProviderTurn {
  provider: OwnRelayProvider["provider"];
  servers: ReadonlyArray<MintedTurnServer>;
  expiresAt: Date;
}

/**
 * Mint the servers of `provider`'s TURN key with `apiToken`, or return
 * `undefined` where `allowedRelays` leave the provider's TURN host out, as
 * core's `providerTurnEntryToMint` judges it; nothing is then contacted.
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
  const entry = providerTurnEntryToMint({
    turn: [{ ...provider, apiToken: apiToken ?? "" }],
    ...(allowedRelays !== undefined && { allowedRelays: [...allowedRelays] }),
  });
  if (entry === undefined) return undefined;
  if (apiToken === undefined)
    throw providerTurnMintError(provider.provider, { kind: "no-token" });
  const outcome = await mintProviderTurnCredential(entry, transport);
  if (outcome.kind !== "minted")
    throw providerTurnMintError(provider.provider, outcome);
  return {
    provider: provider.provider,
    servers: outcome.servers,
    expiresAt: outcome.expiresAt,
  };
}

/** The run notice of a mint: the provider and the expiry, never the
 * credential. */
export function providerTurnNotice(minted: MintedProviderTurn): string {
  return (
    `the ${TURN_PROVIDER_NAMES[minted.provider]} TURN credential was ` +
    `issued for this run and expires at ${minted.expiresAt.toISOString()}`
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
