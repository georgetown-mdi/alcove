/**
 * The managed exchange's relay key registration (docs/spec/RELAY_CREDENTIALS.md,
 * "Registering the rotated relay key"): which runs register, the retry before
 * a run connects of a registration the registrar did not confirm, the signed
 * registration of the rotated key after a run, and the enrollment made with
 * the relay-owner token, and the registration a re-invite makes of its fresh
 * secret's key. The requests and their answers are @alcove/relay's
 * (`relayRegistrarClient.ts`), shared with the command line.
 *
 * Where each credential lives. The pre-rotation secret a registration is
 * signed with is the run's own copy of the record it read inside the
 * run+rotate lock, or the re-invite's copy of the record it replaced, and
 * nothing derived from it is written. The relay-owner
 * token is an argument of {@link enrollManagedRelayRegistrar}, sent in one
 * request and passed to no store.
 */

import {
  WARNING_MESSAGE_MAX_DISPLAY_LENGTH,
  sanitizeForDisplay,
} from "@alcove/untrusted-text/sanitizeForDisplay";
import {
  enrollRelayKey,
  registerRelayKey,
  relayKeyNotRegisteredCause,
  relayRegistrarLabel,
  relayRegistrationNotice,
  relayRegistrationOutcomeDetail,
} from "@alcove/relay/relayRegistrarClient";
import {
  failureCauseSentence,
  markFailureCause,
} from "@alcove/failure-causes/failureCause";
import { getLogger } from "@alcove/untrusted-text/logger";

import {
  clearManagedExchangeRelayRegistrationPending,
  getManagedExchange,
  persistManagedExchangeRelayRegistrar,
} from "./managedExchangeStore";
import { managedRelayKeyNotRegisteredRemedy } from "./managedFailureCopy";
import { runnableManagedExchangeOrRefuse } from "./managedExchangeRecord";
import { withManagedExchangeLock } from "./managedExchangeLock";

import type {
  FailureCause,
  FailureCauseOfKind,
} from "@alcove/failure-causes/failureCause";
import type {
  RelayRegistrationEnvironment,
  RelayRegistrationOutcome,
} from "@alcove/relay/relayRegistrarClient";
import type { RelayRegistrar } from "@alcove/connection-settings/connection";

import type {
  ManagedExchangeRecord,
  RunnableManagedExchangeRecord,
} from "./managedExchangeRecord";
import type { ManagedExchangeLockOptions } from "./managedExchangeLock";

const log = getLogger("managedRelayRegistration");

/** A registration outcome other than the registrar holding the key. */
export type RelayRegistrationFailure = Exclude<
  RelayRegistrationOutcome,
  { kind: "registered" }
>;

/**
 * The registrar a run of `record` registers at: the one the record was
 * enrolled at, when the run relays through the exchange's own relay -- its
 * own relays name at least one TURN url, each minted from the shared secret.
 * `undefined` otherwise. Whatever relay the invitation names is listed beside
 * it and decides nothing here.
 */
export function managedRelayRegistrarForRun(
  record: Pick<ManagedExchangeRecord, "relayRegistrar" | "ownRelay">,
): RelayRegistrar | undefined {
  const registrar = record.relayRegistrar;
  if (registrar === undefined) return undefined;
  return runsRegisterAtOwnRelay(record) ? registrar : undefined;
}

/**
 * Whether each run of `record` registers its new relay key at the registrar
 * the record is enrolled at ({@link managedRelayRegistrarForRun}): its own
 * relays name a TURN url.
 */
export function runsRegisterAtOwnRelay(
  record: Pick<ManagedExchangeRecord, "ownRelay">,
): boolean {
  return (record.ownRelay?.turn.length ?? 0) > 0;
}

/** Where a registration that did not land was made: after a run rotated the
 * secret, in the retry before a run connects, or after a re-invite replaced
 * the secret. */
export type ManagedRelayRegistrationStage = "rotation" | "pending" | "reinvite";

const FAILED_REGISTRATION: Record<
  ManagedRelayRegistrationStage,
  (label: string) => string
> = {
  rotation: (label) =>
    `The exchange's shared secret rotated, and ${label} did not register ` +
    "the relay key derived from the new secret",
  pending: (label) =>
    "This exchange records a relay key registration that was not " +
    `confirmed, and ${label} did not confirm it before this run connected`,
  reinvite: (label) =>
    "The re-invite replaced the exchange's shared secret, and " +
    `${label} did not register the relay key derived from the new secret`,
};

const KEPT_AFTER_FAILED_REGISTRATION: Record<
  ManagedRelayRegistrationStage,
  string
> = {
  rotation: "The run's results stand and the rotated shared secret is kept.",
  pending:
    "Nothing was sent to your partner, and the shared secret is unchanged.",
  reinvite: "The new invitation stands.",
};

/** The cause no registration can resolve: the secret whose key the registrar
 * holds was replaced by a re-invite. */
const KEY_NOT_KEPT = {
  kind: "relay-key-not-registered",
  failure: "key-not-kept",
} as const satisfies FailureCause;

/** What a registration that did not land states, for the `stage` it was made
 * at: the registrar, its answer, the sentence of `cause`, and what is kept. */
function failedRegistrationStatement(
  registrar: RelayRegistrar,
  outcome: RelayRegistrationFailure,
  cause: FailureCauseOfKind<"relay-key-not-registered">,
  stage: ManagedRelayRegistrationStage,
): string {
  // The clause before it already states a registration not confirmed.
  const why =
    cause.failure === "not-confirmed" ? "" : `${failureCauseSentence(cause)} `;
  return (
    `${FAILED_REGISTRATION[stage](relayRegistrarLabel(registrar))} ` +
    `(${relayRegistrationOutcomeDetail(outcome)}). ` +
    `${why}${KEPT_AFTER_FAILED_REGISTRATION[stage]}`
  );
}

/** The notice of a registration that did not land and stopped no run: its
 * statement, then this app's remedy for its cause. */
function failedRegistrationNotice(
  registrar: RelayRegistrar,
  outcome: RelayRegistrationFailure,
  stage: Exclude<ManagedRelayRegistrationStage, "pending">,
): string {
  const cause =
    stage === "reinvite" && outcome.kind === "unavailable"
      ? KEY_NOT_KEPT
      : relayKeyNotRegisteredCause(outcome, stage === "rotation");
  return (
    `${failedRegistrationStatement(registrar, outcome, cause, stage)} ` +
    managedRelayKeyNotRegisteredRemedy(cause)
  );
}

/** The cause and the message of a run stopped before connecting over its
 * relay key registration. */
function registrationStop(
  registrar: RelayRegistrar,
  outcome: ManagedRelayRegistrationStop,
): { cause: FailureCause; message: string } {
  const label = relayRegistrarLabel(registrar);
  const kept = KEPT_AFTER_FAILED_REGISTRATION.pending;
  if (outcome.kind === "key-lost")
    return {
      cause: KEY_NOT_KEPT,
      message:
        `This exchange's re-invite replaced its shared secret, and ${label} ` +
        "did not confirm the relay key derived from the new one. " +
        `${failureCauseSentence(KEY_NOT_KEPT)} ${kept}`,
    };
  if (outcome.kind === "unavailable" && outcome.unreachable !== undefined)
    return {
      cause: outcome.unreachable,
      message:
        `${FAILED_REGISTRATION.pending(label)}. ` +
        `${failureCauseSentence(outcome.unreachable)} ${kept}`,
    };
  const cause = relayKeyNotRegisteredCause(outcome, false);
  return {
    cause,
    message: failedRegistrationStatement(registrar, outcome, cause, "pending"),
  };
}

/** Why a run stopped before connecting over its relay key registration: the
 * registrar's answer to the retry, or `key-lost`, a re-invite's registration
 * that was not confirmed, for which no retry is sent. */
export type ManagedRelayRegistrationStop =
  RelayRegistrationFailure | { kind: "key-lost" };

/**
 * Raised before a run connects when the pending registration it retried was
 * not confirmed, or when a re-invite's registration was not, which no run can
 * confirm. The run stopped before any contact with the partner, so the
 * shared secret is unchanged and the record still holds the pending
 * registration. Holds a catalog cause, whose remedy states the step.
 */
export class ManagedRelayRegistrationError extends Error {
  /** The registrar that did not confirm. */
  readonly registrar: RelayRegistrar;
  /** How it answered, or `key-lost` when nothing was asked. */
  readonly outcome: ManagedRelayRegistrationStop;
  constructor(
    registrar: RelayRegistrar,
    outcome: ManagedRelayRegistrationStop,
  ) {
    const { cause, message } = registrationStop(registrar, outcome);
    super(message);
    markFailureCause(this, cause);
    this.name = "ManagedRelayRegistrationError";
    this.registrar = registrar;
    this.outcome = outcome;
  }
}

/** The store writes a registration makes: injectable for tests. */
export interface ManagedRelayRegistrationStore {
  /** Drops the pending registration and returns the stored record. */
  clearPending: (
    id: string,
    confirmedSecret: string,
  ) => Promise<RunnableManagedExchangeRecord>;
}

const defaultRegistrationStore: ManagedRelayRegistrationStore = {
  clearPending: clearManagedExchangeRelayRegistrationPending,
};

/**
 * Before a run connects: when `current` records a registration the registrar
 * did not confirm, register the key derived from its secret again. While the
 * record holds a previous secret, the request is signed under that secret's
 * relay key, the request the rotation would have sent: a registrar still
 * holding that key takes the rotation, and one already holding the current
 * key takes it as a renewal. Otherwise the key the registrar held before that
 * rotation left with the run that made it, so this is a renewal signed with
 * the current key, which the registrar takes only if it already holds that
 * key -- a rotation whose answer was lost. A confirmed registration drops the
 * pending registration from the record.
 * `env.signal` cancels the renewal and its retries. A registration pending for
 * the reason `"reinvite"` sends nothing: the key the registrar holds is
 * derived from a secret the re-invite replaced, so no renewal can confirm it.
 *
 * @throws {ManagedRelayRegistrationError} if the registrar did not confirm,
 *   or the registration is pending for the reason `"reinvite"`.
 * @throws the reason `env.signal` aborted with, when it cancelled the renewal;
 *   the registration stays pending.
 */
export async function retryPendingManagedRelayRegistration(
  current: RunnableManagedExchangeRecord,
  registrar: RelayRegistrar,
  env: RelayRegistrationEnvironment = {},
  store: ManagedRelayRegistrationStore = defaultRegistrationStore,
): Promise<void> {
  if (current.relayRegistrationPendingSince === undefined) return;
  if (current.relayRegistrationPendingReason === "reinvite")
    throw new ManagedRelayRegistrationError(registrar, { kind: "key-lost" });
  log.info(
    "retrying a relay key registration not confirmed since " +
      `${current.relayRegistrationPendingSince} at ${relayRegistrarLabel(registrar)}`,
  );
  const outcome = await registerRelayKey(
    {
      registrar,
      signingSecret: current.previousSharedSecret ?? current.sharedSecret,
      registeredSecret: current.sharedSecret,
      maxAgeDays: current.tokenMaxAgeDays ?? null,
    },
    env,
  );
  if (outcome.kind !== "registered") {
    env.signal?.throwIfAborted();
    throw new ManagedRelayRegistrationError(registrar, outcome);
  }
  await store.clearPending(current.id, current.sharedSecret);
  log.info(relayRegistrationNotice(registrar, outcome));
}

/** How {@link registerRotatedManagedRelayKey} runs: injectable for tests. */
export type RotatedManagedRelayKeyEnvironment = Omit<
  RelayRegistrationEnvironment,
  "signal" | "lastAttemptSignal"
> & {
  /** The run's cancel: ends the retries, never the request under way. */
  cancel?: AbortSignal;
};

/** What {@link registerRotatedManagedRelayKey} did. */
export type RotatedManagedRelayKeyResult =
  { kind: "registered" } | { kind: "failed"; message: string };

/**
 * After a run rotated the secret: register the relay key derived from
 * `rotatedSecret`, signed with the key derived from `preRotationSecret`, which
 * the registrar holds. A confirmed registration drops the pending
 * registration the rotation write stored; a failed one leaves it for the next
 * run's retry, and its message names the registrar and the next step.
 *
 * `env.cancel`, the run's cancel, ends the retries but reaches no request:
 * the attempt under way when it aborts, or the next one when it aborts
 * between attempts, runs to its timeout and is the last. The pre-rotation
 * secret is held nowhere else, so an abandoned registration would leave a
 * key only the relay-owner token can replace. Never throws: the run's own
 * outcome is not this registration's.
 */
export async function registerRotatedManagedRelayKey(
  params: {
    id: string;
    registrar: RelayRegistrar;
    preRotationSecret: string;
    rotatedSecret: string;
    maxAgeDays: number | null;
  },
  env: RotatedManagedRelayKeyEnvironment = {},
  store: ManagedRelayRegistrationStore = defaultRegistrationStore,
): Promise<RotatedManagedRelayKeyResult> {
  const { id, registrar, preRotationSecret, rotatedSecret, maxAgeDays } =
    params;
  const { cancel, ...transport } = env;
  let outcome: RelayRegistrationOutcome;
  try {
    outcome = await registerRelayKey(
      {
        registrar,
        signingSecret: preRotationSecret,
        registeredSecret: rotatedSecret,
        maxAgeDays,
      },
      { ...transport, lastAttemptSignal: cancel },
    );
  } catch (error) {
    log.error("registering the rotated relay key failed:", error);
    return {
      kind: "failed",
      message: failedRegistrationNotice(
        registrar,
        {
          kind: "unavailable",
          reason: "the registration could not be made",
        },
        "rotation",
      ),
    };
  }
  if (outcome.kind !== "registered")
    return {
      kind: "failed",
      message: failedRegistrationNotice(registrar, outcome, "rotation"),
    };
  log.info(relayRegistrationNotice(registrar, outcome));
  try {
    await store.clearPending(id, rotatedSecret);
  } catch (error) {
    log.warn(
      "the registrar confirmed the rotated relay key, and the record still " +
        "records it as unconfirmed, so the next run confirms it again:",
      error,
    );
  }
  return { kind: "registered" };
}

/**
 * After a re-invite replaced the secret of an enrolled exchange, under the
 * lock the re-invite write took: register the relay key derived from the
 * fresh secret `written` holds, signed with the key derived from the secret
 * `replaced` held, which the registrar holds. A confirmed registration drops
 * the pending registration the re-invite write stored and returns the record
 * as stored; any other outcome is logged with the registrar's answer and
 * returns `written`, whose pending registration's reason names the
 * re-enrollment step. Never throws for the registration: the re-invite
 * stands either way.
 */
export async function registerReinvitedManagedRelayKey(
  replaced: RunnableManagedExchangeRecord,
  written: RunnableManagedExchangeRecord,
  env: RelayRegistrationEnvironment = {},
  store: ManagedRelayRegistrationStore = defaultRegistrationStore,
): Promise<RunnableManagedExchangeRecord> {
  const registrar = written.relayRegistrar;
  if (registrar === undefined) return written;
  let outcome: RelayRegistrationOutcome;
  try {
    outcome = await registerRelayKey(
      {
        registrar,
        signingSecret: replaced.sharedSecret,
        registeredSecret: written.sharedSecret,
        maxAgeDays: written.tokenMaxAgeDays ?? null,
      },
      env,
    );
  } catch (error) {
    log.error("registering the re-invited relay key failed:", error);
    return written;
  }
  if (outcome.kind !== "registered") {
    log.warn(
      sanitizeForDisplay(
        failedRegistrationNotice(registrar, outcome, "reinvite"),
        { maxLength: WARNING_MESSAGE_MAX_DISPLAY_LENGTH },
      ),
    );
    return written;
  }
  log.info(relayRegistrationNotice(registrar, outcome));
  try {
    return await store.clearPending(written.id, written.sharedSecret);
  } catch (error) {
    log.warn(
      "the registrar confirmed the re-invited relay key, and the record " +
        "still records it as unconfirmed:",
      error,
    );
    return written;
  }
}

/** How {@link enrollManagedRelayRegistrar} ended. */
export type ManagedRelayEnrollmentResult =
  | { kind: "enrolled"; record: RunnableManagedExchangeRecord }
  | { kind: "failed"; outcome: RelayRegistrationFailure };

/** The platform boundaries an enrollment drives: injectable for tests. */
export interface ManagedRelayEnrollmentDeps {
  /** Runs `step` under the record's run+rotate lock, requested as `options`
   * says: refused while a run holds it, or queued behind a run just stopped. */
  withLock: <T>(
    id: string,
    step: () => Promise<T>,
    options: ManagedExchangeLockOptions,
  ) => Promise<T>;
  getRecord: (id: string) => Promise<ManagedExchangeRecord | undefined>;
  persistRegistrar: (
    id: string,
    registrar: RelayRegistrar,
    confirmedSecret: string,
  ) => Promise<RunnableManagedExchangeRecord>;
  env?: RelayRegistrationEnvironment;
}

const defaultEnrollmentDeps: ManagedRelayEnrollmentDeps = {
  withLock: withManagedExchangeLock,
  getRecord: getManagedExchange,
  persistRegistrar: persistManagedExchangeRelayRegistrar,
};

/**
 * Enroll a stored exchange at `registrar` and, once the registrar holds the
 * relay key derived from the record's current secret, store the registrar on
 * the record, dropping any pending registration.
 *
 * With `ownerToken`, the relay-owner token enrolls the key -- a `POST`, or the
 * `PUT` that replaces whatever key the registrar holds where `replace` is set.
 * The token is sent in that one request and passed to nothing else. Without
 * it, the registration is a renewal signed with the current key, which
 * confirms a registrar that already holds it: an exchange the command line
 * enrolled, brought here.
 *
 * Runs under the record's run+rotate lock, so no run rotates the secret while
 * the registrar is asked. `lock` defaults to `ifAvailable`; the enrollment that
 * follows stopping this window's waiting run queues instead
 * ({@link ./managedWindowRuns.ts}).
 *
 * @throws {ManagedExchangeLockUnavailableError} if a run holds the lock.
 * @throws {Error} if the record is gone or holds a configuration only.
 * @throws {ManagedRelayRegistrarStaleError} if the secret moved regardless.
 */
export async function enrollManagedRelayRegistrar(
  params: {
    id: string;
    registrar: RelayRegistrar;
    ownerToken?: string;
    replace?: boolean;
    lock?: ManagedExchangeLockOptions;
  },
  deps: ManagedRelayEnrollmentDeps = defaultEnrollmentDeps,
): Promise<ManagedRelayEnrollmentResult> {
  const { id, registrar, ownerToken } = params;
  const lock = params.lock ?? { ifAvailable: true };
  return deps.withLock(
    id,
    async () => {
      const stored = await deps.getRecord(id);
      if (stored === undefined)
        throw new Error(`no managed exchange with id ${id}`);
      const record = runnableManagedExchangeOrRefuse(stored);
      const maxAgeDays = record.tokenMaxAgeDays ?? null;
      const outcome =
        ownerToken === undefined
          ? await registerRelayKey(
              {
                registrar,
                signingSecret: record.sharedSecret,
                registeredSecret: record.sharedSecret,
                maxAgeDays,
              },
              deps.env,
            )
          : await enrollRelayKey(
              {
                registrar,
                sharedSecret: record.sharedSecret,
                maxAgeDays,
                ownerToken,
                replace: params.replace === true,
              },
              deps.env,
            );
      if (outcome.kind !== "registered") return { kind: "failed", outcome };
      return {
        kind: "enrolled",
        record: await deps.persistRegistrar(id, registrar, record.sharedSecret),
      };
    },
    lock,
  );
}

/** The platform boundaries stopping a registration drives: injectable for
 * tests. */
export interface ManagedRelayRegistrationStopDeps {
  /** Runs `step` under the record's run+rotate lock, refusing when a run holds it. */
  withLock: <T>(
    id: string,
    step: () => Promise<T>,
    options: ManagedExchangeLockOptions,
  ) => Promise<T>;
  removeRegistrar: (id: string) => Promise<RunnableManagedExchangeRecord>;
}

const defaultStopDeps: ManagedRelayRegistrationStopDeps = {
  withLock: withManagedExchangeLock,
  removeRegistrar: (id) => persistManagedExchangeRelayRegistrar(id, undefined),
};

/**
 * Stop registering a stored exchange's relay key: drop the registrar it was
 * enrolled at and any pending registration, under the record's run+rotate
 * lock as enrollment is, so no run is registering while it is dropped.
 *
 * @throws {ManagedExchangeLockUnavailableError} if a run holds the lock.
 * @throws {Error} if the record is gone or holds a configuration only.
 */
export async function stopManagedRelayRegistration(
  id: string,
  deps: ManagedRelayRegistrationStopDeps = defaultStopDeps,
): Promise<RunnableManagedExchangeRecord> {
  return deps.withLock(id, () => deps.removeRegistrar(id), {
    ifAvailable: true,
  });
}

/** What a form taking a registrar's exchange id adds to a refusal of it. */
export const EXCHANGE_ID_PRIVACY =
  "The registrar's answers let anyone learn whether an id is enrolled, so " +
  "choose one that names neither party.";

type RelayRegistrarIssues = ReadonlyArray<{
  path: ReadonlyArray<PropertyKey>;
  message: string;
}>;

// The problems of one field of a registrar that failed its schema, in the
// schema's own words with its opening -- the command line's configuration
// key -- replaced by the field's name on the enrollment form.
function relayRegistrarFieldProblems(
  issues: RelayRegistrarIssues,
  field: "url" | "exchangeId",
  schemaPrefix: string,
  formName: string,
): Array<string> {
  return issues
    .filter((issue) => issue.path[0] === field)
    .map((issue) => {
      const rule = issue.message.startsWith(schemaPrefix)
        ? issue.message.slice(schemaPrefix.length)
        : issue.message;
      return `${formName} ${rule}.`;
    });
}

/**
 * The exchange-id problems of a registrar that failed its schema, in the
 * schema's own words with the field named as the enrollment form names it.
 */
export function relayRegistrarExchangeIdProblems(
  issues: RelayRegistrarIssues,
): Array<string> {
  return relayRegistrarFieldProblems(
    issues,
    "exchangeId",
    "relay_registrar.exchange_id ",
    "The exchange id",
  );
}

/**
 * The address problems of a registrar that failed its schema, in the schema's
 * own words with the field named as the enrollment form names it.
 */
export function relayRegistrarUrlProblems(
  issues: RelayRegistrarIssues,
): Array<string> {
  return relayRegistrarFieldProblems(
    issues,
    "url",
    "relay_registrar.url ",
    "The registrar address",
  );
}

/** The message a failed enrollment states: the registrar's answer and what to
 * do next. */
export function managedRelayEnrollmentFailureMessage(
  registrar: RelayRegistrar,
  outcome: RelayRegistrationFailure,
  withToken: boolean,
): string {
  const label = relayRegistrarLabel(registrar);
  const detail = relayRegistrationOutcomeDetail(outcome);
  switch (outcome.kind) {
    case "refused":
      return withToken
        ? `${label} refused the enrollment (${detail}). Check the relay-owner ` +
            "token; if the registrar already holds a key for this exchange id, " +
            "choose to replace it."
        : `${label} does not hold this exchange's current relay key ` +
            `(${detail}). Enter the relay-owner token to enroll the exchange.`;
    case "unavailable":
      return `${label} did not answer (${detail}). Nothing was stored; try again once it answers.`;
    case "rejected":
      return `${label} refused the request (${detail}). Check the registrar address and exchange id.`;
  }
}
