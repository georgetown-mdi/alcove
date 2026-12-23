// The registration a run makes after its shared secret rotates, signed with
// the relay key the registrar holds (docs/spec/RELAY_CREDENTIALS.md, "Registering the
// rotated relay key"), and the retry of one the registrar did not confirm,
// before the next run dials. The signed request and its retries are core's
// `registerRelayKey`; this module holds the key file and exit-code halves.

import {
  ConnectionError,
  UsageError,
  markStatesItsOwnNextStep,
} from "@alcove/errors/errors";
import {
  registerRelayKey,
  relayRegistrationOutcomeDetail,
} from "@alcove/core/relayRegistrarClient";
import { sanitizeErrorForDisplay } from "@alcove/untrusted-text/sanitizeErrorForDisplay";
import type { RelayRegistrar } from "@alcove/connection-settings/connection";
import type { RelayRegistrationEnvironment } from "@alcove/core/relayRegistrarClient";

import { AUTHENTICATION_FAILED_EXIT_CODE } from "@alcove/cli-contract";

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

export { registerRelayKey } from "@alcove/core/relayRegistrarClient";
export type { RelayRegistrationEnvironment } from "@alcove/core/relayRegistrarClient";

/** The step every lost-key outcome names. */
export const RELAY_REENROLLMENT_STEP =
  "enroll the exchange again with the relay-owner token: run " +
  "'alcove relay enroll --replace-relay-key' with this run's --config-file " +
  "and --key-file, and enter the token when asked";

/**
 * The failure a registration outcome other than `registered` becomes, for the
 * `stage` it was made at:
 *
 * - `rotation`: the run's own rotation, after the exchange;
 * - `pending`: the retry of an unconfirmed rotation, before the run dials.
 *
 * A refusal is exit 77 with the re-enrollment step, since the key the
 * registrar holds is not one this run has; an unavailable registrar is a
 * `transport` failure (69); a request the registrar will not take is a usage
 * error (64).
 */
export function relayRegistrationError(
  registrar: RelayRegistrar,
  outcome: Exclude<RelayRegistrationOutcome, { kind: "registered" }>,
  stage: "rotation" | "pending",
  keyStoreKind: KeyStoreKind,
): Error {
  const label = relayRegistrarLabel(registrar);
  const detail = relayRegistrationOutcomeDetail(outcome);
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
  switch (outcome.kind) {
    case "refused":
      return markStatesItsOwnNextStep(
        withExitCode(
          new Error(
            `${what} (${detail}): the registrar does not hold the key this ` +
              `run signed with. ${sent} Until the registrar holds this ` +
              `exchange's current key, the relay refuses this party's runs; ` +
              `${RELAY_REENROLLMENT_STEP}.`,
          ),
          AUTHENTICATION_FAILED_EXIT_CODE,
        ),
      );
    case "unavailable": {
      const next =
        stage === "pending"
          ? "Run the exchange again once the registrar answers."
          : "The next run retries the registration before it dials; if " +
            `the registrar then refuses it, ${RELAY_REENROLLMENT_STEP}.`;
      if (outcome.unreachable !== undefined)
        return relayRegistrarUnreachableError(
          what,
          outcome.unreachable,
          `${sent} ${next}`,
        );
      return new ConnectionError(
        `${what}: ${detail}. ${sent} ${next}`,
        "transport",
      );
    }
    case "rejected":
      return new UsageError(
        `${what}: it refused the request (${detail}). ${sent} Check ` +
          "connection.relay_registrar in the configuration; once it is " +
          `corrected, ${RELAY_REENROLLMENT_STEP}.`,
      );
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
 * After a run: when `keyStore` holds a secret other than
 * `preRotationSecret` -- the run rotated it -- register the relay key derived
 * from the rotated secret, signed with the key derived from
 * `preRotationSecret`, which the registrar holds. `preRotationSecret` is the
 * run's in-memory copy; nothing derived from it is written. A confirmed
 * registration drops the key file's pending marker; a failed one leaves it
 * for the next run's retry. The rotated secret is never rolled back.
 */
export async function registerRotatedRelayKey(
  params: {
    registrar: RelayRegistrar;
    preRotationSecret: string;
    keyStore: KeyStore;
    maxAgeDays: number | null;
  },
  env: RelayRegistrationEnvironment = {},
): Promise<RotatedRelayKeyResult> {
  const { registrar, preRotationSecret, keyStore, maxAgeDays } = params;
  const keyStoreKind = keyStore.kind;
  let current: KeyFile | undefined;
  try {
    current = await keyStore.load({ warnOnPermissive: false });
  } catch (err) {
    return {
      kind: "failed",
      error: new Error(
        `the ${keyStoreWords(keyStoreKind).noun} could not be read back to ` +
          "register the rotated relay key at " +
          `${relayRegistrarLabel(registrar)}; ${RELAY_REENROLLMENT_STEP}.`,
        { cause: err },
      ),
    };
  }
  if (current === undefined || current.sharedSecret === preRotationSecret)
    return { kind: "not-rotated" };
  const outcome = await registerRelayKey(
    {
      registrar,
      signingSecret: preRotationSecret,
      registeredSecret: current.sharedSecret,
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
    await keyStore.clearRelayRegistrationPending(current.sharedSecret);
  } catch (clearError) {
    return { kind: "registered", outcome, clearError, keyStoreKind };
  }
  return { kind: "registered", outcome, keyStoreKind };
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
  if (result.clearError !== undefined)
    log.info(
      `the ${keyStoreWords(result.keyStoreKind).noun} still records the ` +
        "registration as unconfirmed, so the next run confirms it again " +
        "before it dials: " +
        sanitizeErrorForDisplay(result.clearError),
    );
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
