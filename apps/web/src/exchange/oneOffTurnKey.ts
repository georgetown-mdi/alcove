/**
 * The Cloudflare TURN key of a one-off exchange: the relay plan of a run that
 * mints from it, and what a failed mint shows. The key's API token is typed
 * for the run and held in the page's memory alone
 * (docs/spec/CREDENTIAL_STORAGE.md, "Browser TURN provider token").
 */

import {
  TURN_PROVIDER_KEY_ID_LABEL,
  relayPlanWithProviderTurn,
  turnKeyFailureOf,
} from "@psi/transport/providerTurn";
import {
  failureCauseOf,
  failureCauseSentence,
} from "@alcove/failure-causes/failureCause";
import { TURN_PROVIDER_NAMES } from "@alcove/connection-settings/turnProviders";
import { ownRelayRead } from "@psi/transport/ownRelaySetting";
import { relayPlanForRun } from "@psi/transport/runRelayPlan";

import {
  turnCredentialNotMintedTitle,
  turnKeyRefusedTitle,
  webRemedyForCause,
} from "./webFailureRemedy";

import type { OwnRelay, RelayUrls } from "@psi/transport/ownRelaySetting";
import type {
  RunRelayPlan,
  RunRelayPlanDependencies,
} from "@psi/transport/runRelayPlan";
import type { ExchangeSeat } from "./exchangeRun";
import type { ProviderTurnMintError } from "@psi/transport/providerTurn";
import type { RunFailure } from "./runFailure";
import type { TurnProviderTransport } from "@alcove/core/turnProvider";

/** The API token typed for a one-off run's TURN key, read each time a run
 * starts. */
export interface OneOffTurnToken {
  token: string;
  /** Drops the typed token. Called beside the update that records the run's
   * failure or its outputs, so the render that first shows either has no token
   * left to retry with. */
  dropToken: () => void;
}

/** The relay settings a one-off exchange committed. */
export interface OneOffRelaySettings {
  /** The relay the accepted invitation names; unset on the inviter's run. */
  invitationRelay?: RelayUrls;
  allowedRelays?: ReadonlyArray<string>;
  ownRelay?: OwnRelay;
  defaultRelayOn?: boolean;
}

/**
 * The relay plan of a one-off run (`relayPlanForRun`), with the servers minted
 * from its own relay's TURN key where it names one
 * (`relayPlanWithProviderTurn`).
 *
 * @throws {ProviderTurnMintError} where the run holds no token or the mint
 *   does not yield servers.
 */
export function oneOffRunRelayPlan(
  sharedSecret: string,
  settings: OneOffRelaySettings,
  turnToken: Pick<OneOffTurnToken, "token"> | undefined,
  dependencies: RunRelayPlanDependencies,
  transport?: TurnProviderTransport,
): Promise<RunRelayPlan> {
  const { invitationRelay, allowedRelays, ownRelay } = settings;
  const provider = ownRelay?.provider;
  return relayPlanWithProviderTurn(
    provider && {
      provider,
      readToken: () => turnToken?.token.trim() || undefined,
      ...(transport !== undefined && { transport }),
    },
    allowedRelays,
    dependencies.onRunNotice,
    (providerTurnLeftOut) =>
      relayPlanForRun(sharedSecret, invitationRelay, allowedRelays, {
        readOwn: () => ownRelayRead(ownRelay),
        switchedOn: () => settings.defaultRelayOn === true,
        ...dependencies,
        ...(providerTurnLeftOut !== undefined && { providerTurnLeftOut }),
      }),
  );
}

// Where each seat changes the key id: it is fixed once the invitation is
// created, and once the acceptor's exchange starts.
const WRONG_KEY_ID_STEP: Readonly<Record<ExchangeSeat, string>> = {
  inviter:
    "If the key id is wrong, choose Start over with a fresh invitation and " +
    "correct it under Connection settings.",
  acceptor:
    "If the key id is wrong, choose Change connection settings and correct it.",
};

const KEY_NOT_FOUND_STEP: Readonly<Record<ExchangeSeat, string>> = {
  inviter:
    "Choose Start over with a fresh invitation, check the " +
    `"${TURN_PROVIDER_KEY_ID_LABEL}" under Connection settings, and send ` +
    "your partner the new invitation.",
  acceptor:
    "Choose Change connection settings and check the " +
    `"${TURN_PROVIDER_KEY_ID_LABEL}".`,
};

/**
 * The alert of a one-off run whose TURN key yielded no servers. A missing or
 * refused token takes the retry, which asks for the token again; a key the
 * provider does not have fails the same way until its id changes.
 */
export function oneOffTurnKeyFailure(
  error: ProviderTurnMintError,
  seat: ExchangeSeat,
): Omit<RunFailure, "retry"> {
  const { provider } = error;
  const keyFailure = turnKeyFailureOf(error);
  if (keyFailure?.reason === "no-token")
    return {
      category: "exchange",
      title: "This run has no API token",
      message:
        `This run had no API token for your ${TURN_PROVIDER_NAMES[provider]} ` +
        "TURN key, so it stopped before connecting. Enter the token below, " +
        "then choose Try again.",
    };
  const cause = failureCauseOf(error);
  const stated = cause && failureCauseSentence(cause);
  if (keyFailure === undefined)
    return {
      category: "exchange",
      title: turnCredentialNotMintedTitle(provider),
      message: [stated, cause && webRemedyForCause(cause)]
        .filter((part) => part !== undefined)
        .join(" "),
    };
  if (keyFailure.reason === 404)
    return {
      category: "config",
      title: turnKeyRefusedTitle(provider),
      message:
        `${stated} The key may have been deleted. ` + KEY_NOT_FOUND_STEP[seat],
      changeTurnKey: true,
    };
  return {
    category: "exchange",
    title: turnKeyRefusedTitle(provider),
    message:
      `${stated} Enter the token again below, then choose Try again. ` +
      WRONG_KEY_ID_STEP[seat],
    changeTurnKey: true,
    freshInvitationBesideRetry: true,
  };
}
