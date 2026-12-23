import type { TurnProviderEntry } from "./connection.ts";

/** The relay providers a `turn` entry can mint its servers and credential from. */
export const TURN_PROVIDERS = ["cloudflare"] as const;

/** Each provider as an operator-facing message names it. */
export const TURN_PROVIDER_NAMES: Readonly<
  Record<TurnProviderEntry["provider"], string>
> = { cloudflare: "Cloudflare" };

/** The HTTP statuses with which a TURN provider refuses the key id or its API token. */
export const TURN_KEY_REFUSED_STATUSES = [401, 403, 404] as const;
