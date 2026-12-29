/**
 * The Cloudflare TURN key of a one-off exchange: the relay plan of a run that
 * mints from it, what a failed mint shows, and the API token a save of the
 * finished run stores. Until that save the token is held in the page's memory
 * alone (docs/spec/CREDENTIAL_STORAGE.md, "Browser TURN provider token").
 */

import {
  TURN_PROVIDER_KEY_ID_LABEL,
  relayPlanWithProviderTurn,
  runNeedsTurnToken,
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
import type { TurnProviderTransport } from "@alcove/relay/turnProvider";
import type { TurnTokenSave } from "./manageOfferModel";

/** The API token typed for a one-off run's TURN key, read each time a run
 * starts. */
export interface OneOffTurnToken {
  token: string;
  /** Drops the typed token. Called beside the update that records the run's
   * failure, so the render that first shows it has no token left to retry
   * with, and once the run has finished with no save offered
   * (`useFinishedRunTurnToken`). */
  dropToken: () => void;
  /** Whether the page shows the run's own screen, which offers to save the
   * exchange with this token once the run finishes. Absent where it offers no
   * save. */
  saveOffered?: boolean;
}

/**
 * The API token a save of a finished one-off exchange stores beside it, or
 * `undefined` where the saved exchange's runs would not use one
 * (`runNeedsTurnToken`) or the page no longer holds it.
 */
export function turnTokenToSave(
  settings: Parameters<typeof runNeedsTurnToken>[0],
  typed: string,
): string | undefined {
  const token = typed.trim();
  return token !== "" && runNeedsTurnToken(settings) ? token : undefined;
}

/** What a save does with the typed token ({@link turnTokenToSave}), or
 * `undefined` where the saved exchange's runs would not use one. */
export function turnTokenSave(
  settings: Parameters<typeof runNeedsTurnToken>[0],
  typed: string,
): TurnTokenSave | undefined {
  if (!runNeedsTurnToken(settings)) return undefined;
  return turnTokenToSave(settings, typed) === undefined ? "not-held" : "stored";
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
      ...(dependencies.signal !== undefined && { signal: dependencies.signal }),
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
// created, and once the acceptor's exchange starts. The inviter's Start over
// opens an empty setup after a reload, so its steps name no value to find
// there.
const WRONG_KEY_ID_STEP: Readonly<Record<ExchangeSeat, string>> = {
  inviter:
    "If the key id is wrong, choose Start over with a fresh invitation, " +
    "enter the right one under Connection settings, and send your partner " +
    "the new invitation.",
  acceptor:
    "If the key id is wrong, choose Change connection settings and correct it.",
};

const KEY_NOT_FOUND_STEP: Readonly<Record<ExchangeSeat, string>> = {
  inviter:
    "Choose Start over with a fresh invitation, enter the right " +
    `"${TURN_PROVIDER_KEY_ID_LABEL}" under Connection settings, and send ` +
    "your partner the new invitation.",
  acceptor:
    "Choose Change connection settings and check the " +
    `"${TURN_PROVIDER_KEY_ID_LABEL}".`,
};

const OTHER_KEY_OR_NONE_STEP: Readonly<Record<ExchangeSeat, string>> = {
  inviter:
    "To use another TURN key or none, choose Start over with a fresh " +
    "invitation, set that under Connection settings, and send your partner " +
    "the new invitation.",
  acceptor:
    "To use another TURN key or none, choose Change connection settings.",
};

// The inviter's step stands in the message, since Start over always leads to
// a run; the acceptor's leads to one only on an invitation that still runs.
function changeKeyStep(
  message: string,
  seat: ExchangeSeat,
  steps: Readonly<Record<ExchangeSeat, string>>,
): Pick<RunFailure, "message" | "changeTurnKeyStep"> {
  return seat === "inviter"
    ? { message: `${message} ${steps.inviter}` }
    : { message, changeTurnKeyStep: steps.acceptor };
}

/**
 * The alert of a one-off run whose TURN key yielded no servers. A missing or
 * refused token takes the retry, which asks for the token again; a key the
 * provider does not have fails the same way until its id changes. Where
 * the provider issued nothing, the alert offers the way to change or remove
 * the key.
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
        "TURN key, so it stopped before connecting.",
      retryStep: "Enter the token below, then choose Try again.",
    };
  const cause = failureCauseOf(error);
  const stated = cause && failureCauseSentence(cause);
  if (keyFailure === undefined)
    return {
      category: "exchange",
      title: turnCredentialNotMintedTitle(provider),
      ...changeKeyStep(`${stated}`, seat, OTHER_KEY_OR_NONE_STEP),
      ...(cause !== undefined && { retryStep: webRemedyForCause(cause) }),
      freshInvitationBesideRetry: true,
    };
  if (keyFailure.reason === 404)
    return {
      category: "config",
      title: turnKeyRefusedTitle(provider),
      ...changeKeyStep(
        `${stated} The key may have been deleted.`,
        seat,
        KEY_NOT_FOUND_STEP,
      ),
    };
  return {
    category: "exchange",
    title: turnKeyRefusedTitle(provider),
    ...changeKeyStep(`${stated}`, seat, WRONG_KEY_ID_STEP),
    retryStep: "Enter the token again below, then choose Try again.",
    freshInvitationBesideRetry: true,
  };
}
