// The registration a run makes after its shared secret rotates, signed with
// the relay key the registrar holds (docs/spec/RELAY_CREDENTIALS.md, "Registering the
// rotated relay key"), and the retry of one the registrar did not confirm,
// before the next run dials. The signed request and its retries are @alcove/relay's
// `registerRelayKey`; this module holds the key file and exit-code halves.

import {
  ConnectionError,
  markStatesItsOwnNextStep,
  UsageError,
} from "@alcove/errors/errors";
import {
  failureCauseSentence,
  markFailureCause,
} from "@alcove/failure-causes/failureCause";
import {
  RELAY_REGISTRATION_CANCELLED_REASON,
  registerRelayKey,
  relayKeyNotRegisteredCause,
  relayRegistrationOutcomeDetail,
} from "@alcove/relay/relayRegistrarClient";
import { sanitizeErrorForDisplay } from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import type { RelayRegistrar } from "@alcove/connection-settings/connection";
import type { RelayRegistrationEnvironment } from "@alcove/relay/relayRegistrarClient";

import { AUTHENTICATION_FAILED_EXIT_CODE } from "@alcove/cli-contract";

import { keyFileRepairClause, RELAY_REENROLLMENT_STEP } from "./failureRemedy";
import type { KeyFile } from "./keyFile";
import type { KeyStore } from "./keyStore";
import { keyStoreWords, type KeyStoreKind } from "./keyStoreWords";
import {
  relayRegistrarLabel,
  relayRegistrarUnreachableError,
  relayRegistrationNotice,
  type RelayRegistrationOutcome,
} from "./relayRegistrar";
import { renderFailureForOperator, withExitCode } from "./util/exit";

export { registerRelayKey } from "@alcove/relay/relayRegistrarClient";
export type { RelayRegistrationEnvironment } from "@alcove/relay/relayRegistrarClient";

/**
 * The failure a registration outcome other than `registered` becomes, for the
 * `stage` it was made at:
 *
 * - `rotation`: the run's own rotation, after the exchange;
 * - `pending`: the retry of an unconfirmed rotation, before the run dials.
 *
 * A refusal is exit 77, since the key the registrar holds is not one this run
 * has; an unavailable registrar is a `transport` failure (69); a request the
 * registrar will not take is a usage error (64). Each holds a catalog cause,
 * whose remedy states the step, and links the registrar's own answer.
 */
export function relayRegistrationError(
  registrar: RelayRegistrar,
  outcome: Exclude<RelayRegistrationOutcome, { kind: "registered" }>,
  stage: "rotation" | "pending",
  keyStoreKind: KeyStoreKind,
): Error {
  const label = relayRegistrarLabel(registrar);
  const what =
    stage === "rotation"
      ? `the exchange's shared secret rotated, and ${label} did not register ` +
        "the relay key derived from the new secret"
      : `the ${keyStoreWords(keyStoreKind).noun} records a relay key ` +
        `registration that was not confirmed, and ${label} did not confirm ` +
        "it before this run dialed";
  const sent =
    stage === "pending"
      ? "Nothing was sent to your partner, and the shared secret is unchanged."
      : "The rotated shared secret is kept.";
  if (outcome.kind === "unavailable" && outcome.unreachable !== undefined) {
    const next =
      stage === "pending"
        ? "Run the exchange again once the registrar answers."
        : "The next run retries the registration before it dials; if " +
          `the registrar then refuses it, ${RELAY_REENROLLMENT_STEP}.`;
    return relayRegistrarUnreachableError(
      what,
      outcome.unreachable,
      `${sent} ${next}`,
    );
  }
  const cause = relayKeyNotRegisteredCause(outcome, stage === "rotation");
  // The clause before it already states a registration not confirmed.
  const why =
    cause.failure === "not-confirmed" ? "" : ` ${failureCauseSentence(cause)}`;
  const message = `${what}.${why} ${sent}`;
  const answer = {
    cause: new Error(relayRegistrationOutcomeDetail(outcome)),
  };
  switch (outcome.kind) {
    case "refused":
      return markFailureCause(
        withExitCode(
          new Error(message, answer),
          AUTHENTICATION_FAILED_EXIT_CODE,
        ),
        cause,
      );
    case "unavailable":
      return markFailureCause(
        new ConnectionError(message, "transport", answer),
        cause,
      );
    case "rejected":
      return markFailureCause(new UsageError(message, answer), cause);
  }
}

/** What {@link registerRotatedRelayKey} did. */
export type RotatedRelayKeyResult =
  | { kind: "not-rotated" }
  | {
      kind: "registered";
      outcome: Extract<RelayRegistrationOutcome, { kind: "registered" }>;
      /** A failure to drop the confirmed pending registration from the store. */
      clearError?: unknown;
      /** The store the key is kept in, which the clear's failure names. */
      keyStoreKind: KeyStoreKind;
    }
  | { kind: "failed"; error: Error };

/**
 * After a run that rotated the secret to `rotatedSecret`: when `keyStore`
 * holds exactly that secret, register the relay key derived from it, signed
 * with the key derived from `preRotationSecret`, which the registrar holds.
 * Any other stored secret is `not-rotated`: the one the run loaded, where its
 * save failed, or another run's. `preRotationSecret` is the run's in-memory
 * copy; nothing derived from it is written. A confirmed
 * registration drops the key file's pending marker; a failed one leaves it
 * for the next run's retry. The rotated secret is never rolled back.
 */
export async function registerRotatedRelayKey(
  params: {
    registrar: RelayRegistrar;
    preRotationSecret: string;
    rotatedSecret: string;
    keyStore: KeyStore;
    maxAgeDays: number | null;
  },
  env: RelayRegistrationEnvironment = {},
): Promise<RotatedRelayKeyResult> {
  const { registrar, preRotationSecret, rotatedSecret, keyStore, maxAgeDays } =
    params;
  const keyStoreKind = keyStore.kind;
  let current: KeyFile | undefined;
  try {
    current = await keyStore.load({ warnOnPermissive: false });
  } catch (err) {
    const repair = keyFileRepairClause(err);
    const first = repair === undefined ? "" : `${repair}, then `;
    return {
      kind: "failed",
      error: markStatesItsOwnNextStep(
        new Error(
          `the ${keyStoreWords(keyStoreKind).noun} could not be read back to ` +
            "register the rotated relay key at " +
            `${relayRegistrarLabel(registrar)}; ${first}${RELAY_REENROLLMENT_STEP}.`,
          { cause: err },
        ),
      ),
    };
  }
  if (current?.sharedSecret !== rotatedSecret) return { kind: "not-rotated" };
  const outcome = await registerRelayKey(
    {
      registrar,
      signingSecret: preRotationSecret,
      registeredSecret: rotatedSecret,
      maxAgeDays,
    },
    env,
  );
  if (outcome.kind !== "registered")
    return {
      kind: "failed",
      error: relayRegistrationError(
        registrar,
        outcome,
        "rotation",
        keyStoreKind,
      ),
    };
  try {
    await keyStore.clearRelayRegistrationPending(rotatedSecret);
  } catch (clearError) {
    return { kind: "registered", outcome, clearError, keyStoreKind };
  }
  return { kind: "registered", outcome, keyStoreKind };
}

/**
 * The failure of a registration {@link registerRotatedRelayKey} had not
 * confirmed when `givenUp` aborted. The request may still reach the registrar.
 */
export async function rotatedRelayKeyGivenUp(
  registrar: RelayRegistrar,
  keyStoreKind: KeyStoreKind,
  givenUp: AbortSignal,
): Promise<RotatedRelayKeyResult> {
  if (!givenUp.aborted)
    await new Promise<void>((resolve) => {
      givenUp.addEventListener("abort", () => resolve(), { once: true });
    });
  return {
    kind: "failed",
    error: relayRegistrationError(
      registrar,
      { kind: "unavailable", reason: RELAY_REGISTRATION_CANCELLED_REASON },
      "rotation",
      keyStoreKind,
    ),
  };
}

/**
 * Log what {@link registerRotatedRelayKey} did, and return whether the
 * registration failed: a failure is logged at error level with its next step.
 */
export function logRotatedRelayKey(
  result: RotatedRelayKeyResult,
  registrar: RelayRegistrar,
  log: {
    info: (m: string) => void;
    error: (m: string) => void;
  },
): boolean {
  if (result.kind === "not-rotated") return false;
  if (result.kind === "failed") {
    log.error(renderFailureForOperator(result.error));
    return true;
  }
  log.info(relayRegistrationNotice(registrar, result.outcome));
  if (result.clearError !== undefined) {
    const repair = keyFileRepairClause(result.clearError);
    log.info(
      `the ${keyStoreWords(result.keyStoreKind).noun} still records the ` +
        "registration as unconfirmed, so the next run confirms it again " +
        "before it dials: " +
        sanitizeErrorForDisplay(result.clearError) +
        (repair === undefined ? "" : `\nBefore that run, ${repair}.`),
    );
  }
  return false;
}

/**
 * Before a run dials: when the key file records a rotation the registrar did
 * not confirm, register the key derived from `sharedSecret` again. While the
 * key file holds a previous secret, the request is signed under that secret's
 * relay key, the request the rotation would have sent: a registrar still
 * holding that key takes the rotation, and one already holding the current
 * key takes it as a renewal. Otherwise the secret before the rotation left
 * with the run that made it, so the request is a renewal signed with the
 * current key, which the registrar takes only if it already holds that key --
 * a rotation whose answer was lost. A confirmed registration drops the
 * marker; anything else throws the classified failure
 * ({@link relayRegistrationError}, stage `pending`).
 */
export async function retryPendingRelayRegistration(
  params: {
    registrar: RelayRegistrar;
    keyStore: KeyStore;
    sharedSecret: string;
    previousSharedSecret?: string;
    maxAgeDays: number | null;
  },
  env: RelayRegistrationEnvironment = {},
): Promise<Extract<RelayRegistrationOutcome, { kind: "registered" }>> {
  const { registrar, keyStore, sharedSecret, maxAgeDays } = params;
  const outcome = await registerRelayKey(
    {
      registrar,
      signingSecret: params.previousSharedSecret ?? sharedSecret,
      registeredSecret: sharedSecret,
      maxAgeDays,
    },
    env,
  );
  if (outcome.kind !== "registered")
    throw relayRegistrationError(registrar, outcome, "pending", keyStore.kind);
  await keyStore.clearRelayRegistrationPending(sharedSecret);
  return outcome;
}
